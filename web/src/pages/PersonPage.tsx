import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { PenLine } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { http } from "../api/client";
import { personSource, type GuestKey } from "../api/guestChat";
import { personApi, saveKey, savedKey, type PersonInfo, type PersonRoom, type PersonState } from "../api/person";
import type { BoardItem } from "../api/roomActivities";
import QuazarMark from "../components/brand/QuazarMark";
import ControlButton from "../components/constellation/ControlButton";
import { Board } from "../components/constellation/RoomBoard";
import { when } from "../components/constellation/guide/text";
import Button from "../components/ui/Button";
import GuestChat, { useGuestChat } from "./GuestChat";
import { errorText, useGuestCall, type GuestJoin } from "./GuestCall";
import s from "./GuestPage.module.css";
import p from "./PersonPage.module.css";

const POLL_MS = 3000;
const BOARD_MS = 2500;
const FOLLOW_MS = 20_000;

const roomName = (room: PersonRoom) => (room.others.length ? `Вместе с: ${room.others.join(", ")}` : "Личная Комната");

/** Что сейчас происходит — одной-двумя строками. Кто у учителя, не говорим никогда. */
export function waitingText(state: PersonState): string {
  if (!state.approved) return `${state.teacher_name} видит, что вы пришли, и скоро решит, впустить ли вас. Не закрывайте страницу.`;
  return state.busy ? "Учитель пока занят — вас скоро позовут. Не закрывайте страницу." : "Учитель видит, что вы пришли, и скоро вас впустит. Не закрывайте страницу.";
}

/**
 * Личная ссылка ученика «Путеводной». Аккаунт не нужен: устройство узнаём по ключу в браузере.
 * Между встречами здесь переписка, файлы и доска; «Войти» — сразу к учителю или в Очередь.
 */
export default function PersonPage() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const [key, setKey] = useState<GuestKey | null>(() => savedKey(code));
  const [info, setInfo] = useState<PersonInfo | null>(null);
  const [state, setState] = useState<PersonState | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [boardOpen, setBoardOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  // Нажал «Войти» и ещё не вышел сам: пропало место в Очереди или связь — просимся снова без вопросов.
  const wants = useRef(false);
  const joining = useRef(false);
  // Встречу закончил учитель. Если он тут же впустил в другую Комнату («Новая Комната на всех») — идём следом.
  const endedAt = useRef(0);
  // Комната, в которой уже говорим: сервер узнаёт о входе чуть позже и ещё секунду отвечает «впустили».
  const joined = useRef<string | null>(null);
  const keyNow = useRef(key);
  keyNow.current = key;

  const rooms = state?.rooms ?? [];
  const channelId = (state?.status === "inside" && state.channel_id) || (rooms.some((r) => r.channel_id === picked) ? picked : rooms[0]?.channel_id) || null;
  const room = rooms.find((r) => r.channel_id === channelId);

  const boardButton = <ControlButton icon={<PenLine />} pressed={boardOpen} label={boardOpen ? "Скрыть доску" : "Доска"}
    onClick={() => setBoardOpen(!boardOpen)} />;
  const call = useGuestCall({
    base: `/person/${encodeURIComponent(code)}`, link: "person", starKind: "guide", alertKey: `visit:${code}`, themed: true,
    chatOpen, unread, onChat: () => setChatOpen(!chatOpen), extra: boardButton,
    onLeft: (why) => {
      joined.current = null;
      wants.current = why === "lost";
      if (why === "ended") endedAt.current = Date.now();
      setNote(why === "ended" ? "Встреча закончилась." : why === "lost" ? "Связь прервалась — возвращаемся…" : null);
      if (why === "me" && keyNow.current) void personApi.leave(code, keyNow.current).catch(() => {});
      void poll();
    },
  });
  const { error, setError } = call;
  const inCall = call.state === "in" || call.state === "joining";

  const source = useMemo(() => (key && state?.approved && channelId ? personSource(code, key, channelId) : null),
    [code, key, state?.approved, channelId]);
  const chat = useGuestChat(source, chatOpen);
  useEffect(() => setUnread(chat.unread), [chat.unread]);

  // Другая ссылка в той же вкладке. Учитель выдал свою — ключ остаётся прежним, разговор не рвём.
  useEffect(() => {
    const saved = savedKey(code);
    if (saved?.identity !== keyNow.current?.identity) {
      setKey(saved);
      setState(null);
    }
    setGone(null);
    if (saved) return;
    let active = true;
    setInfo(null);
    personApi.info(code).then((i) => { if (active) setInfo(i); })
      .catch((err) => { if (active) setGone(errorText(err, "Ссылка не открывается. Проверьте интернет и обновите страницу.")); });
    return () => { active = false; };
  }, [code]);

  const accept = (next: PersonState) => {
    setState(next);
    if (next.code !== code && keyNow.current) {
      saveKey(next.code, keyNow.current);
      saveKey(code, null);
      navigate(`/visit/${next.code}`, { replace: true });
    }
  };

  const poll = useCallback(async () => {
    const me = key;
    if (!me) return;
    try {
      let next = await personApi.state(code, me);
      if (keyNow.current !== me) return;
      if (next.status === "idle" && wants.current && !joining.current) next = await personApi.knock(code, me, picked);
      if (next.status === "refused") wants.current = false;
      if (keyNow.current === me) accept(next);
    } catch (err) {
      if (keyNow.current !== me || !axios.isAxiosError(err)) return;
      if (err.response?.status === 410) {
        // Ссылку заменили или человека убрали: ключ больше ничего не значит.
        saveKey(code, null);
        setKey(null);
        setState(null);
        void call.leave();
        personApi.info(code).then(setInfo).catch((e) => setGone(errorText(e, "Ссылка больше не действует")));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, key, picked]);

  useEffect(() => {
    if (!key) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      await poll();
      if (!stopped) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    const wake = () => { if (document.visibilityState === "visible") void poll(); };
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [key, poll]);

  // Закрыл страницу — Очередь и Комната узнают сразу, а не через полторы минуты.
  useEffect(() => {
    if (!key) return;
    const bye = () => { if (wants.current || inCall) personApi.leaveNow(code, key); };
    window.addEventListener("pagehide", bye);
    return () => window.removeEventListener("pagehide", bye);
  }, [code, key, inCall]);

  const goIn = async () => {
    if (!key || joining.current) return;
    joining.current = true;
    joined.current = admitted;
    endedAt.current = 0;
    wants.current = true;
    setNote(null);
    const ok = await call.join(() => http.post<GuestJoin>(`/person/${encodeURIComponent(code)}/join`, key).then((r) => r.data));
    // Не вышло — ждём нажатия, а не стучимся по кругу.
    if (!ok) {
      wants.current = false;
      joined.current = null;
    }
    joining.current = false;
    void poll();
  };
  // Впустили: сразу, из Очереди или в другую Комнату прямо посреди встречи.
  const admitted = state?.status === "admitted" ? state.channel_id : null;
  useEffect(() => {
    if (admitted && admitted !== joined.current && (wants.current || call.state === "in" || Date.now() - endedAt.current < FOLLOW_MS)) void goIn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admitted, state]);

  const run = async (job: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (err) {
      setError(errorText(err, fallback));
    }
    setBusy(false);
  };
  const open = () => run(async () => {
    const mine = await personApi.open(code, name.trim());
    saveKey(code, mine);
    setKey(mine);
    // Новое устройство само по себе ждать не умеет: сразу просимся к учителю.
    if (!info?.fresh) wants.current = true;
  }, "Не получилось открыть. Попробуйте ещё раз.");
  const enter = () => run(async () => {
    wants.current = true;
    setNote(null);
    try {
      accept(await personApi.knock(code, key!, channelId));
    } catch (err) {
      wants.current = false;
      throw err;
    }
  }, "Не получилось войти. Попробуйте ещё раз.");
  const giveUp = () => run(async () => {
    wants.current = false;
    await personApi.leave(code, key!);
    await poll();
  }, "Не получилось выйти из Очереди. Попробуйте ещё раз.");

  const teacher = state?.teacher_name ?? info?.teacher_name;
  const waiting = state?.status === "waiting";
  const withChat = chatOpen && !!source;
  return (
    <div className={withChat ? `${s.page} ${s.pageWithChat}` : s.page}>
      <div className={`${s.card} ${boardOpen && room ? s.cardWithScreen : call.cardClass}`}>
        <QuazarMark className={s.logo} title="Quazar" />
        {gone ? <div className={s.error} role="alert">{gone}</div> : !teacher && <p className={s.hint}>Открываем вашу Комнату…</p>}
        {teacher && !gone && <div>
          <div className={s.title}>{state?.approved ? "Ваша Комната" : teacher}</div>
          <div className={s.sub}>{state?.approved ? `${state.name} · ${teacher}` : state?.star_name ?? info?.star_name}</div>
        </div>}
        {error && <div className={s.error} role="alert">{error}</div>}
        {note && !inCall && <p className={s.hint} role="status">{note}</p>}

        {!key && info && !gone && (
          <form className={s.form} onSubmit={(e) => { e.preventDefault(); void open(); }}>
            {!info.fresh && <input className={s.input} value={name} maxLength={40} autoFocus placeholder="Как вас зовут?"
              aria-label="Ваше имя" onChange={(e) => setName(e.target.value)} />}
            <Button type="submit" look="primary" disabled={busy || (!info.fresh && !name.trim())}>
              {info.fresh ? "Открыть мою Комнату" : "Попроситься к учителю"}
            </Button>
            <p className={s.hint}>{info.fresh
              ? "Регистрация не нужна. Мы запомним это устройство: дальше ссылка откроется сразу."
              : "Вы здесь впервые с этого устройства. Учитель увидит, кто пришёл, и впустит вас."}</p>
          </form>
        )}

        {call.inside}
        {call.state === "joining" && <p className={s.hint} role="status">Входим…</p>}

        {state && !inCall && !gone && <>
          {waiting ? <div className={p.waiting} role="status">
            <b>Вы в Очереди</b>
            <p className={s.hint}>{waitingText(state)}</p>
          </div> : state.status === "refused" ? <p className={s.hint} role="status">Учитель пока не может вас принять. Попробуйте через минуту.</p>
            : !state.approved && <p className={s.hint}>Чтобы войти, попроситесь к учителю.</p>}
          {!waiting && rooms.length > 1 && <div className={p.rooms} role="group" aria-label="Ваши Комнаты">
            {rooms.map((r) => <Button key={r.channel_id} look={r.channel_id === channelId ? "primary" : "secondary"}
              aria-pressed={r.channel_id === channelId} onClick={() => setPicked(r.channel_id)}>{roomName(r)}</Button>)}
          </div>}
          {room?.starts_at && !waiting && <p className={p.next}>
            {Date.parse(room.starts_at) <= Date.now() ? "Встреча уже идёт" : `Следующая встреча: ${when(room.starts_at)}`}
            {Date.parse(room.starts_at) > Date.now() && <small> по Москве</small>}
          </p>}
          {state.approved && !rooms.length && <p className={s.hint}>Комнаты сейчас нет — напишите учителю.</p>}
          {waiting ? <Button disabled={busy} onClick={() => void giveUp()}>Не ждать</Button>
            : (room || !state.approved) && <Button look="go" disabled={busy || state.status === "refused"} onClick={() => void enter()}>
              {state.approved ? "Войти" : "Попроситься к учителю"}
            </Button>}
          {source && <div className={p.tools}>
            <Button onClick={() => setChatOpen(!chatOpen)} aria-pressed={chatOpen}>
              {unread ? `Чат и файлы · ${unread}` : "Чат и файлы"}
            </Button>
            <Button onClick={() => setBoardOpen(!boardOpen)} aria-pressed={boardOpen}>Доска</Button>
          </div>}
          {source && <p className={s.hint}>Писать и отправлять файлы можно в любое время, не только на встрече.</p>}
        </>}

        {boardOpen && key && room && <PersonBoard key={room.channel_id} code={code} me={key} channelId={room.channel_id} />}
      </div>
      {call.outside}
      {withChat && <GuestChat source={source} chat={chat} onClose={() => setChatOpen(false)}
        note="Эту переписку видят только те, кому открыта ваша Комната." />}
    </div>
  );
}

/** Доска Комнаты. У ученика нет своего канала событий — спрашиваем, пока она открыта. */
function PersonBoard({ code, me, channelId }: { code: string; me: GuestKey; channelId: string }) {
  const [board, setBoard] = useState<Record<string, BoardItem>>({});
  const [editable, setEditable] = useState(false);
  // Ответ, вышедший раньше моей правки, её не отменяет.
  const edits = useRef(0);
  const load = useCallback(async () => {
    const before = edits.current;
    const next = await personApi.board(code, me, channelId);
    if (before !== edits.current) return;
    setBoard(Object.fromEntries(next.items.map((item) => [item.id, item])));
    setEditable(next.editable);
  }, [code, me, channelId]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      await load().catch(() => {});
      if (!stopped) timer = setTimeout(() => void tick(), BOARD_MS);
    };
    void tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [load]);
  const change = async (job: () => Promise<unknown>) => {
    edits.current++;
    try {
      await job();
    } finally {
      edits.current++;
      await load().catch(() => {});
    }
  };
  return (
    <section aria-label="Доска">
      {!editable && <p className={s.hint}>Рисовать можно во время встречи.</p>}
      <Board board={board} readOnly={!editable} actions={{
        me: me.identity,
        put: (id, item) => change(() => personApi.putItem(code, me, channelId, id, item)),
        remove: (item) => change(() => personApi.deleteItem(code, me, channelId, item)),
      }} />
    </section>
  );
}
