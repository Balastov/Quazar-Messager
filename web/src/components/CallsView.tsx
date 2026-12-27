import { useEffect, useState, type ReactNode } from "react";
import { PhoneIncoming, PhoneMissed, PhoneOutgoing } from "lucide-react";
import type { CallHistoryItem } from "../api/types";
import InboxBell from "./InboxBell";
import { useAuthStore } from "../store/auth";
import { useChatStore } from "../store/chat";
import { useCallStore } from "../store/call";
import { useProfileStore } from "../store/profile";
import UserAvatar from "./UserAvatar";
import { IconPhone, IconVideo } from "./icons";
import s from "./CallsView.module.css";
import { compareNames, displayName } from "../utils/profile";

type Tab = "all" | "missed" | "contacts";

const isMissed = (h: CallHistoryItem, myId?: string) =>
  h.caller_id !== myId && (h.status === "missed" || h.status === "busy");

function duration(sec: number): string {
  if (sec < 60) return `${sec} с`;
  const min = Math.floor(sec / 60);
  return min < 60 ? `${min} мин` : `${Math.floor(min / 60)} ч ${min % 60} мин`;
}

/** Итог звонка словами: направление показывает значок, поэтому здесь только главное. */
function outcome(h: CallHistoryItem, isOut: boolean): string {
  const kind = h.media === "audio" ? "" : "Видео · ";
  if (h.status === "ringing") return `${kind}Вызов`;
  if (h.status === "active") return `${kind}Идёт`;
  if (h.status === "ended") return kind + (h.duration_sec != null ? duration(h.duration_sec) : isOut ? "Исходящий" : "Входящий");
  if (h.status === "missed") return kind + (isOut ? "Нет ответа" : "Пропущен");
  if (h.status === "rejected") return kind + (isOut ? "Отклонён" : "Вы отклонили");
  if (h.status === "busy") return kind + (isOut ? "Занято" : "Вы были заняты");
  return `${kind}Не соединилось`;
}

function dayLabel(iso: string): string {
  const day = new Date(iso);
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const ago = Math.round((start(new Date()) - start(day)) / 86_400_000);
  if (ago === 0) return "Сегодня";
  if (ago === 1) return "Вчера";
  return day.toLocaleDateString("ru", { day: "numeric", month: "long",
    ...(day.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
}

export default function CallsView() {
  const [tab, setTab] = useState<Tab>("all");
  const chats = useChatStore((st) => st.chats);
  const currentUser = useAuthStore((st) => st.user);
  const history = useCallStore((st) => st.history);
  const loadHistory = useCallStore((st) => st.loadHistory);
  const startAudioCall = useCallStore((st) => st.startAudioCall);
  const startVideoCall = useCallStore((st) => st.startVideoCall);
  const callPhase = useCallStore((st) => st.phase);
  const callBusy = callPhase !== "idle" && callPhase !== "ended";

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const peers = chats
    .filter((c) => c.type === "direct")
    .map((c) => {
      const other = c.members.find((m) => m.user.id !== currentUser?.id)?.user;
      return {
        chatId: c.id,
        userId: other?.id ?? "",
        user: other,
        username: displayName(other) ?? "Неизвестный",
        avatar_url: other?.avatar_url ?? null,
      };
    })
    .filter((p) => p.userId)
    .sort((a, b) => compareNames(a.username, b.username));

  const shown = tab === "missed" ? history.filter((h) => isMissed(h, currentUser?.id)) : history;
  const days: { label: string; items: CallHistoryItem[] }[] = [];
  for (const h of shown) {
    const label = dayLabel(h.started_at);
    if (days[days.length - 1]?.label !== label) days.push({ label, items: [] });
    days[days.length - 1].items.push(h);
  }

  const peerName = (userId: string | null) => {
    if (!userId) return "Неизвестный";
    const p = peers.find((x) => x.userId === userId);
    return p?.username ?? "Пользователь";
  };

  const peerAvatar = (userId: string | null) => {
    if (!userId) return null;
    return peers.find((x) => x.userId === userId)?.avatar_url ?? null;
  };

  const callButtons = (chatId: string | null, userId: string | null, name: string) => {
    const disabled = !chatId || !userId || callBusy;
    return <div className={s.actions}>
      <button type="button" className={s.iconBtn} title="Аудиозвонок" aria-label={`Аудиозвонок: ${name}`} disabled={disabled}
        onClick={() => { if (chatId && userId) void startAudioCall(chatId, userId); }}><IconPhone size={18} /></button>
      <button type="button" className={s.iconBtn} title="Видеозвонок" aria-label={`Видеозвонок: ${name}`} disabled={disabled}
        onClick={() => { if (chatId && userId) void startVideoCall(chatId, userId); }}><IconVideo size={18} /></button>
    </div>;
  };
  // Нажатие на человека открывает его карточку: оттуда можно написать.
  const person = (userId: string | null, name: string, avatar: string | null, detail?: ReactNode) => (
    <button type="button" className={`${s.person} qz-no-glow`} disabled={!userId} title={`Карточка: ${name}`}
      onClick={() => { if (userId) useProfileStore.getState().open({ userId, hint: peers.find((p) => p.userId === userId)?.user }); }}>
      <UserAvatar username={name} avatarUrl={avatar} userId={userId} />
      <span className={s.meta}><span className={s.name}>{name}</span>{detail}</span>
    </button>
  );
  const tabButton = (id: Tab, label: string) => (
    <button type="button" className={tab === id ? `${s.tab} ${s.tabActive}` : s.tab} aria-pressed={tab === id}
      onClick={() => setTab(id)}>{label}</button>
  );

  return (
    <div className={s.root}>
      <div className={s.header}>
        <h2 className={s.title}>Звонки</h2>
        <InboxBell variant="floating" />
      </div>
      <div className={tab === "contacts" ? `${s.columns} ${s.showContacts}` : s.columns}>
        {/* Телефон: три вкладки. На широком экране контакты стоят отдельной колонкой, их вкладка не нужна. */}
        <div className={s.tabs}>
          {tabButton("all", "Недавние")}
          {tabButton("missed", "Пропущенные")}
          <span className={s.phoneOnly}>{tabButton("contacts", "Контакты")}</span>
        </div>
        <section className={s.history} aria-label="История звонков">
          {days.length === 0 && (
            <p className={s.empty}>{tab === "missed" ? "Пропущенных звонков нет." : "Звонков пока не было. Выберите, кому позвонить, в контактах."}</p>
          )}
          {days.map((day) => (
            <div key={day.label}>
              <h3 className={s.day}>{day.label}</h3>
              {day.items.map((h) => {
                const isOut = h.caller_id === currentUser?.id;
                const otherId = isOut ? h.callee_id : h.caller_id;
                const name = peerName(otherId);
                const missed = isMissed(h, currentUser?.id);
                const Direction = missed ? PhoneMissed : isOut ? PhoneOutgoing : PhoneIncoming;
                return (
                  <div key={h.id} className={s.item}>
                    {person(otherId, name, peerAvatar(otherId),
                      <span className={missed ? `${s.detail} ${s.missed}` : s.detail}>
                        <Direction size={14} role="img" aria-label={isOut ? "Исходящий" : "Входящий"} />
                        <span>{outcome(h, isOut)}</span>
                      </span>)}
                    <time className={s.time} dateTime={h.started_at}>
                      {new Date(h.started_at).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" })}
                    </time>
                    {callButtons(h.chat_id, otherId, name)}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
        <section className={s.contacts} aria-label="Контакты">
          <h3 className={s.contactsTitle}>Контакты</h3>
          {peers.length === 0 && (
            <p className={s.empty}>Нет контактов для звонка. Начните чат — они появятся здесь.</p>
          )}
          {peers.map((p) => (
            <div key={p.chatId} className={s.item}>
              {person(p.userId, p.username, p.avatar_url)}
              {callButtons(p.chatId, p.userId, p.username)}
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
