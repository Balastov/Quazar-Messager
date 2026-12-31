import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { PenLine } from "lucide-react";
import { useParams } from "react-router-dom";
import { http } from "../api/client";
import { personSource, type GuestKey } from "../api/guestChat";
import {
  confirmed, dropProfile, personApi, saveProfile, savedProfiles, type PersonInfo, type PersonRoom, type PersonState, type Profile,
} from "../api/person";
import type { BoardItem } from "../api/roomActivities";
import QuazarMark from "../components/brand/QuazarMark";
import ControlButton from "../components/constellation/ControlButton";
import { Board } from "../components/constellation/RoomBoard";
import { when } from "../components/constellation/guide/text";
import Button from "../components/ui/Button";
import { useAuthStore } from "../store/auth";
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
 * Страница ученика «Путеводной»: ссылка одна на всех, аккаунт не нужен. Незнакомый называет имя и ждёт, пока учитель
 * отметит, кто это; дальше устройство узнаём по ключу в браузере и только переспрашиваем: «Вы Соня?»
 * Между встречами здесь переписка, файлы и доска; «Войти» — сразу к учителю или в Очередь.
 */
export default function PersonPage() {
  const { code = "" } = useParams();
  const [key, setKey] = useState<GuestKey | null>(null);
  const [info, setInfo] = useState<PersonInfo | null>(null);
  // Кто уже приходил с этого устройства: спросим, кто сейчас. «Это не я» — знакомимся заново.
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [other, setOther] = useState(false);
  const account = useAuthStore((st) => st.user?.first_name);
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

  const meet = useCallback(async () => {
    const next = await personApi.info(code);
    const known = savedProfiles(next.star_id);
    const mine = confirmed(next.star_id);
    setInfo(next);
    setProfiles(known);
    setKey(known.find((k) => k.identity === mine) ?? null);
  }, [code]);
  useEffect(() => {
    setKey(null);
    setState(null);
    setInfo(null);
    setGone(null);
    setOther(false);
    meet().catch((err) => setGone(errorText(err, "Ссылка не открывается. Проверьте интернет и обновите страницу.")));
  }, [meet]);

  const accept = (next: PersonState) => {
    setState(next);
    // Учитель мог записать иначе, чем человек представился, — в следующий раз спросим «Вы Соня?» по-учительски.
    if (info && key && savedProfiles(info.star_id).find((k) => k.identity === key.identity)?.name !== next.name) saveProfile(info.star_id, { ...key, name: next.name });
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
        // Устройство отвязали или человека убрали: ключ больше ничего не значит.
        if (info) dropProfile(info.star_id, me.identity);
        wants.current = false;
        setKey(null);
        setState(null);
        void call.leave();
        meet().catch((e) => setGone(errorText(e, "Ссылка больше не действует")));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, key, picked, info, meet]);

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
  const use = (mine: Profile) => {
    saveProfile(info!.star_id, mine);
    confirmed(info!.star_id, mine.identity);
    setKey(mine);
  };
  /** known — сервер узнал сам, имя не спрашиваем. */
  const open = (known?: string) => run(async () => {
    const mine = await personApi.open(code, known ? "" : name.trim(), known ? false : other);
    // Новое устройство само по себе ждать не умеет: сразу просимся к учителю.
    if (!known) wants.current = true;
    use({ ...mine, name: known ?? name.trim() });
  }, "Не получилось открыть. Попробуйте ещё раз.");
  const notMe = () => {
    confirmed(info!.star_id, null);
    setProfiles(savedProfiles(info!.star_id));
    setOther(!!state);
    wants.current = false;
    if (key && state?.status === "waiting") void personApi.leave(code, key).catch(() => {});
    setKey(null);
    setState(null);
    setNote(null);
    setChatOpen(false);
    setBoardOpen(false);
  };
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

  // Кого можно узнать: ключи этого браузера, а если они стёрлись — кого вспомнил сервер.
  const familiar = [
    ...profiles.map((k) => ({ name: k.name, go: () => use(k) })),
    ...(info?.known_as && !profiles.some((k) => k.name === info.known_as) ? [{ name: info.known_as, go: () => void open(info.known_as!) }] : []),
  ];
  const choosing = !key && !!info && !gone && !other && familiar.length > 0;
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

        {choosing && <div className={s.form} role="group" aria-label="Кто пришёл">
          <p className={p.next}>{familiar.length > 1 ? "Кто пришёл?" : `Вы ${familiar[0].name}?`}</p>
          {familiar.map((f, i) => <Button key={i} look="primary" disabled={busy} onClick={f.go}>
            {familiar.length > 1 ? f.name : "Да, это я"}
          </Button>)}
          <Button disabled={busy} onClick={() => setOther(true)}>{familiar.length > 1 ? "Меня здесь нет" : "Это не я"}</Button>
        </div>}
        {!key && info && !gone && !choosing && (
          <form className={s.form} onSubmit={(e) => { e.preventDefault(); void open(); }}>
            <input className={s.input} value={name} maxLength={40} autoFocus placeholder="Как вас зовут?"
              aria-label="Ваше имя" onChange={(e) => setName(e.target.value)} />
            <Button type="submit" look="primary" disabled={busy || !name.trim()}>Попроситься к учителю</Button>
            {!other && account && !name && <Button onClick={() => setName(account.slice(0, 40))}>Я {account}</Button>}
            <p className={s.hint}>Регистрация не нужна. Учитель увидит, кто пришёл, и впустит вас, а это устройство мы запомним.</p>
            {other && familiar.length > 0 && <Button look="quiet" onClick={() => setOther(false)}>Назад</Button>}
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
          {!waiting && <Button look="quiet" onClick={notMe}>Я не {state.name}</Button>}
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
