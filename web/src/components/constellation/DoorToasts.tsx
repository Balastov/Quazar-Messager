import { Armchair, DoorOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { useAuthStore } from "../../store/auth";
import { useDoorsStore } from "../../store/doors";
import { useStarsStore } from "../../store/stars";
import { usePresenting } from "../../notifications/presenting";
import { roomDoor } from "./rules";
import { roomWords } from "./words";
import s from "./Constellation.module.css";
import Mark from "./Mark";

/** Приглашения «Позвать», стуки в двери и статус своего стука — поверх любой вкладки. */
export default function DoorToasts() {
  const invites = useDoorsStore((st) => st.invites);
  const knocks = useDoorsStore((st) => st.knocks);
  const myKnock = useDoorsStore((st) => st.myKnock);
  const notice = useDoorsStore((st) => st.notice);
  const { acceptInvite, dismissInvite, answer, cancelKnock, dismissNotice } = useDoorsStore.getState();
  const details = useStarsStore((st) => st.details);
  const myId = useAuthStore((st) => st.user?.id);
  const [now, setNow] = useState(Date.now());
  // Демонстрация экрана: карточки ждут её окончания (пока не истекли), звук стука остаётся.
  const presenting = usePresenting();

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(dismissNotice, 7000);
    return () => clearTimeout(timer);
  }, [notice, dismissNotice]);

  const liveInvites = invites.filter((i) => i.expiresAt > now);
  // Карточки стука — тем, кто может впустить в эту комнату (главный, хозяин кабинета, админы…).
  const pending = Object.values(knocks).filter(
    (k) => k.knock.status === "pending" && k.receivedAt + k.expires_in * 1000 > now
  );
  const canAnswer = (starId: string, channelId: string) => {
    const detail = details[starId];
    const channel = detail?.channels.find((c) => c.id === channelId);
    return detail && channel ? roomDoor(detail, channel, myId).canAnswer : true;
  };
  const visibleKnocks = pending.filter((k) => canAnswer(k.star_id, k.knock.channel_id));

  if (presenting || (!liveInvites.length && !visibleKnocks.length && !myKnock && !notice)) return null;

  return (
    <div className={s.doorStack} aria-live="polite">
      {liveInvites.map((invite) => (
        <div key={invite.channelId} className={s.doorCard}>
          <div className={s.doorTitle}>
            <Mark icon={DoorOpen} size={16} /> {invite.fromName} зовёт вас в «{invite.roomName}»
          </div>
          <div className={s.doorSub}>{invite.starName}</div>
          <div className={s.doorActions}>
            <button type="button" className={`${s.primary} ${s.small}`} onClick={() => void acceptInvite(invite)}>
              {roomWords(details[invite.starId]?.kind, invite.roomName).enter}
            </button>
            <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => dismissInvite(invite)}>
              Не сейчас
            </button>
          </div>
        </div>
      ))}

      {visibleKnocks.map((k) => (
        <div key={k.knock.id} className={`${s.doorCard} ${s.doorCardKnock}`}>
          <div className={s.doorTitle}>
            <Mark icon={DoorOpen} size={16} /> {k.user_name} стучится в «{k.room_name}»
          </div>
          <div className={s.doorSub}>{k.star_name}</div>
          <div className={s.doorActions}>
            <button type="button" className={`${s.primary} ${s.small}`} onClick={() => void answer(k.knock.id, "admit")}>
              Впустить
            </button>
            <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => void answer(k.knock.id, "wait")}>
              В зал ожидания
            </button>
            <button type="button" className={`${s.danger} ${s.small}`} onClick={() => void answer(k.knock.id, "deny")}>
              Отказать
            </button>
          </div>
        </div>
      ))}

      {myKnock && (
        <div className={s.doorCard}>
          <div className={s.doorTitle}>
            {myKnock.status === "pending"
              ? <><Mark icon={DoorOpen} size={16} /> Вы постучались в «{myKnock.roomName}» — ждём ответа…</>
              : <><Mark icon={Armchair} size={16} /> Вы в зале ожидания — вас впустят в «{myKnock.roomName}»</>}
          </div>
          <div className={s.doorActions}>
            <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => void cancelKnock()}>
              {myKnock.status === "pending" ? "Отменить стук" : "Больше не ждать"}
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className={s.doorCard}>
          <div className={s.doorTitle}>{notice}</div>
          <div className={s.doorActions}>
            <button type="button" className={`${s.secondary} ${s.small}`} onClick={dismissNotice}>
              Понятно
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
