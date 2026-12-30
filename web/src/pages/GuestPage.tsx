import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { http } from "../api/client";
import { guestSource } from "../api/guestChat";
import { rememberGuestLink } from "../api/stars";
import { useAuthStore } from "../store/auth";
import GuestChat, { useGuestChat } from "./GuestChat";
import { errorText, useGuestCall, type GuestJoin } from "./GuestCall";
import s from "./GuestPage.module.css";
import QuazarMark from "../components/brand/QuazarMark";

interface GuestInfo {
  star_name: string;
  room_name: string;
  expires_at: string;
  listen_only: boolean;
}

const NAME_KEY = "quazar-guest-name";

/**
 * Гость по ссылке: без аккаунта, только эта комната. Видит, кто внутри и кто говорит,
 * смотрит демонстрацию экрана и показывает свой, может выключить микрофон и выйти.
 * Больше ничего из Звезды гостю не видно.
 *
 * Вошли в аккаунт Quazar — ссылка открывается в приложении: Комната появится там под вашим
 * именем, пока ссылка действует.
 */
export default function GuestPage() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const signedIn = useAuthStore((st) => !!st.token);
  const [info, setInfo] = useState<GuestInfo | null>(null);
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem(NAME_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const call = useGuestCall({
    base: `/guest/${encodeURIComponent(code)}`, link: code, listenOnly: info?.listen_only, starKind: "work",
    alertKey: `guest:${code}`, themed: !signedIn, chatOpen, unread, onChat: () => setChatOpen(!chatOpen),
    onLeft: () => setChatOpen(false),
  });
  const { state, setState, error, setError, chatKey } = call;
  const source = useMemo(() => (chatKey ? guestSource(code, chatKey) : null), [code, chatKey]);
  const chat = useGuestChat(source, chatOpen);
  useEffect(() => setUnread(chat.unread), [chat.unread]);

  useEffect(() => {
    let active = true;
    setInfo(null); setError(null); setState("form");
    http
      .get<GuestInfo>(`/guest/${encodeURIComponent(code)}`)
      .then((r) => { if (active) setInfo(r.data); })
      .catch((err) => { if (active) setError(errorText(err, "Ссылка не открывается")); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  // С аккаунтом — сразу в приложение: там ссылку «примут» и покажут Комнату.
  const openInApp = () => {
    rememberGuestLink(code);
    navigate(signedIn ? "/" : "/auth", { replace: true });
  };
  useEffect(() => {
    if (signedIn && info) openInApp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, info]);

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    try {
      localStorage.setItem(NAME_KEY, clean);
    } catch {
      // ignore
    }
    await call.join(() => http.post<GuestJoin>(`/guest/${encodeURIComponent(code)}/join`, { name: clean }).then((r) => r.data));
  };

  return (
    <div className={chatOpen ? `${s.page} ${s.pageWithChat}` : s.page}>
      <div className={`${s.card} ${call.cardClass}`}>
        <QuazarMark className={s.logo} title="Quazar" />
        {!info && !error && <p className={s.hint}>Открываем приглашение…</p>}
        {info && (
          <>
            <div className={s.title}>{info.room_name}</div>
            <div className={s.sub}>{info.star_name} · вас пригласили как гостя</div>
          </>
        )}
        {error && <div className={s.error}>{error}</div>}

        {info && signedIn && <p className={s.hint}>Открываем в Quazar…</p>}
        {info && !signedIn && state !== "in" && state !== "left" && (
          <form className={s.form} onSubmit={(e) => void join(e)}>
            <input
              className={s.input}
              value={name}
              maxLength={40}
              autoFocus
              placeholder="Как вас представить?"
              aria-label="Ваше имя"
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit" className={s.primary} disabled={!name.trim() || state === "joining"}>
              {state === "joining" ? "Входим…" : "Войти в Комнату"}
            </button>
            <p className={s.hint}>
              {info.listen_only
                ? "В этой комнате только слушают — микрофон не понадобится."
                : "Браузер спросит доступ к микрофону. Регистрироваться не нужно."}
            </p>
            {state === "form" && (
              <p className={s.hint}>
                Есть аккаунт Quazar?{" "}
                <button type="button" className={s.linkButton} onClick={openInApp}>
                  Войдите
                </button>{" "}
                — и Комната появится в приложении под вашим именем.
              </p>
            )}
          </form>
        )}

        {call.inside}

        {state === "left" && (
          <>
            <p className={s.hint}>Вы вышли из Комнаты.</p>
            <button type="button" className={s.secondary} onClick={() => setState("form")}>
              Войти снова
            </button>
          </>
        )}
      </div>
      {call.outside}
      {chatOpen && source && <GuestChat source={source} chat={chat} onClose={() => setChatOpen(false)}
        note="Здесь видно только то, что написали, пока вы в Комнате." />}
    </div>
  );
}
