import { Folder, ListTodo, MessageSquare } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { starsApi, type StarChannel, type StarDetail, type StarMessage } from "../../api/stars";
import { listTimestamp } from "../../chat/listTimestamp";
import { openHelp } from "../../help/store";
import { useAuthStore } from "../../store/auth";
import { isBlockedIn, useBlocksStore } from "../../store/blocks";
import { useDoorsStore } from "../../store/doors";
import { useStarsStore } from "../../store/stars";
import { useUiStore } from "../../store/ui";
import { useVoiceStore } from "../../store/voice";
import { socket } from "../../ws/socket";
import UnreadBadge from "../chat/UnreadBadge";
import { IconBack, IconPlanet } from "../icons";
import Button from "../ui/Button";
import UserAvatar from "../UserAvatar";
import { latestText, liveRooms, peopleLine, type LiveRoom } from "./overview";
import { apiError, HIDDEN_PEOPLE_HINT, presenceAvatar, presenceName, roomDoor, splitHidden } from "./rules";
import StarAvatar from "./StarAvatar";
import { useStarDisplayName } from "./StarProfiles";
import { roomWords } from "./words";
import s from "./Constellation.module.css";
import o from "./StarOverview.module.css";

interface Props {
  detail: StarDetail;
  onOpenChannel: (channel: StarChannel) => void;
  onOpenMap: () => void;
  onBack?: () => void;
}

/** «Обзор» рабочей Звезды: кто сейчас разговаривает и что нового в чатах. */
export default function StarOverview({ detail, onOpenChannel, onOpenMap, onBack }: Props) {
  const hintSeen = useUiStore((st) => st.starHintSeen);
  const rooms = liveRooms(detail);
  return (
    <div className={o.view}>
      <header className={s.channelHeader}>
        {onBack && <button type="button" className={s.iconBtn} onClick={onBack} aria-label="Назад"><IconBack /></button>}
        <div className={s.channelTitle}>
          <span className={s.channelTitleName}>Обзор</span>
          <span className={s.channelTitleSub}>Что сейчас происходит в Звезде</span>
        </div>
      </header>
      <div className={o.scroll}>
        <div className={o.column}>
          {!hintSeen && <StarHint detail={detail} />}
          <section className={o.section} aria-labelledby="overview-live">
            <h2 id="overview-live">Сейчас разговаривают</h2>
            {rooms.map((room) => (
              <RoomRow key={room.channel.id} detail={detail} room={room} onOpenChannel={onOpenChannel} />
            ))}
            {rooms.length === 0 && (
              <div className={o.card}>
                <span className={o.text}>
                  <strong>Пока тихо</strong>
                  <span>Войдите в любую Комнату, и коллеги увидят вас здесь.</span>
                </span>
                <Button onClick={onOpenMap}>Карта офиса</Button>
              </div>
            )}
          </section>
          <Latest detail={detail} onOpenChannel={onOpenChannel} />
        </div>
      </div>
    </div>
  );
}

/** Что такое Звезда — один раз, пока не нажмут «Понятно». */
function StarHint({ detail }: { detail: StarDetail }) {
  const word = (icon: ReactNode, text: string) => <b><span aria-hidden>{icon}</span>{text}</b>;
  return (
    <aside className={o.hint} aria-label="Что такое Звезда">
      <span className={o.hintAvatar} aria-hidden><StarAvatar name={detail.name} url={detail.avatar_url} /></span>
      <div className={o.hintText}>
        <strong>Это Звезда, <br />общее место вашей команды</strong>
        <p>
          Здесь её {word(<MessageSquare size={14} />, "чаты")}, {word(<Folder size={14} />, "файлы")},{" "}
          {word(<ListTodo size={14} />, "задачи")}, {word(<IconPlanet size={14} />, "комнаты")} для разговоров и отдыха.
        </p>
      </div>
      <div className={o.hintButtons}>
        <Button look="go" onClick={() => openHelp("glossary")}>Подробнее</Button>
        <Button look="quiet" onClick={() => useUiStore.getState().setStarHintSeen(true)}>Понятно</Button>
      </div>
    </aside>
  );
}

function RoomRow({ detail, room, onOpenChannel }: {
  detail: StarDetail;
  room: LiveRoom;
  onOpenChannel: (channel: StarChannel) => void;
}) {
  const { channel, people } = room;
  const myId = useAuthStore((st) => st.user?.id);
  const here = useVoiceStore((st) => st.status !== "idle" && st.channelId === channel.id);
  const { shown, hidden } = splitHidden(people);
  const floor = detail.floors.length > 1 ? detail.floors.find((f) => f.id === channel.floor_id)?.name : undefined;
  const full = people.length >= (channel.capacity ?? 10) && !people.some((p) => p.user_id === myId);
  const words = roomWords(detail.kind, channel.name);
  const label = here ? "Открыть" : roomDoor(detail, channel, myId).entersFreely ? "Присоединиться" : "Постучаться";
  const enter = () => {
    onOpenChannel(channel);
    if (!here) void useDoorsStore.getState().enterRoom(detail, channel);
  };
  return (
    <div className={`${o.card} ${o.room}`}>
      {shown.length > 0 && (
        <span className={o.faces} aria-hidden>
          {shown.slice(0, 3).map((p) => (
            <UserAvatar key={p.user_id} username={presenceName(detail, p)} avatarUrl={presenceAvatar(detail, p)} size="sm" />
          ))}
        </span>
      )}
      <span className={o.text} title={hidden ? HIDDEN_PEOPLE_HINT : undefined}>
        <strong>{peopleLine(shown.map((p) => presenceName(detail, p)), hidden)}</strong>
        <span>{floor ? `${channel.name}, ${floor}` : channel.name}</span>
      </span>
      <Button
        look={here ? "secondary" : "primary"}
        disabled={full}
        title={full ? words.full : undefined}
        aria-label={`${full ? words.full : label}: ${channel.name}`}
        onClick={enter}
      >
        {full ? "Мест нет" : label}
      </Button>
    </div>
  );
}

function Latest({ detail, onOpenChannel }: { detail: StarDetail; onOpenChannel: (channel: StarChannel) => void }) {
  const nameOf = useStarDisplayName(detail);
  const unread = useStarsStore((st) => st.unread);
  useBlocksStore(); // заблокировали или разблокировали — перерисуемся
  const [messages, setMessages] = useState<StarMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const request = useRef(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Сообщения приходят пачками — перечитываем один раз.
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setRefresh((n) => n + 1), 400);
    };
    const offEvent = socket.on((event) => {
      if (
        (event.type === "star_message" || event.type === "star_message_edited" || event.type === "star_message_deleted") &&
        event.star_id === detail.id
      ) later();
    });
    const offStatus = socket.onStatus((open) => { if (open) later(); });
    return () => { clearTimeout(timer); offEvent(); offStatus(); };
  }, [detail.id]);

  useEffect(() => {
    const id = ++request.current;
    starsApi.latest(detail.id)
      .then((list) => {
        if (request.current !== id) return;
        setMessages(list);
        setError(null);
      })
      .catch((cause) => {
        if (request.current === id) setError(apiError(cause, "Не удалось загрузить чаты"));
      });
    return () => { request.current++; };
  }, [detail.id, refresh]);

  const rows = (messages ?? []).flatMap((message) => {
    const channel = detail.channels.find((c) => c.id === message.channel_id);
    return channel ? [{ message, channel }] : [];
  });
  return (
    <section className={o.section} aria-labelledby="overview-latest" aria-busy={messages === null && !error}>
      <h2 id="overview-latest">Последнее в чатах</h2>
      {error && (
        <div role="alert" className={o.card}>
          <span className={o.text}><span>{error}</span></span>
          <Button onClick={() => setRefresh((n) => n + 1)}>Повторить</Button>
        </div>
      )}
      {rows.map(({ message, channel }) => {
        const author = message.bot_name ?? nameOf(message.sender) ?? "";
        const blocked = isBlockedIn(message.sender?.id, "satellites");
        const text = blocked ? "Сообщение скрыто" : latestText(message);
        return (
          <button key={channel.id} type="button" className={`${o.card} ${o.row}`} onClick={() => onOpenChannel(channel)}>
            <UserAvatar username={author || channel.name} avatarUrl={blocked ? null : message.sender?.avatar_url} size="sm" />
            <span className={o.text}>
              <strong>{channel.name}</strong>
              <span>{author && !blocked && message.kind !== "system" ? `${author}: ${text}` : text}</span>
            </span>
            <span className={o.side}>
              <time dateTime={message.created_at}>{listTimestamp(message.created_at)}</time>
              <UnreadBadge count={unread[channel.id]?.count ?? 0} mentions={unread[channel.id]?.mentions ?? 0} />
            </span>
          </button>
        );
      })}
      {messages !== null && !error && rows.length === 0 && (
        <p className={o.empty}>Сообщений пока нет. Напишите первое, остальным будет проще.</p>
      )}
    </section>
  );
}
