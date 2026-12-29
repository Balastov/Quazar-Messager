import { CalendarDays, Clock, DoorOpen, FileText, Info, Mic, PlayCircle, Timer, UserPlus, Users } from "lucide-react";
import type {
  StargazerCard, StargazerMeetingCard, StargazerMembersCard, StargazerRecordingsCard, StargazerTaskTimeCard,
  StargazerVisitsCard,
} from "../../api/stars";
import { formatMinutes, formatMoment, formatPeriod, plural } from "./stargazer";
import v from "./StargazerView.module.css";

export interface CardActions {
  /** Открыть сообщение «Запись встречи» в чате комнаты. */
  openMessage: (channelId: string, messageId: string) => void;
  /** Итоги: по записи — recordingId; итоги комнаты без записи — roomRecapId + roomId. */
  openRecap: (recapId: string, roomId?: string) => void;
}

function CardHead({ icon, title, meta }: { icon: React.ReactNode; title: string; meta?: string }) {
  return (
    <header className={v.cardHead}>
      <span className={v.cardIcon} aria-hidden>{icon}</span>
      <h4>{title}</h4>
      {meta && <span className={v.cardMeta}>{meta}</span>}
    </header>
  );
}

function VisitsCard({ card }: { card: StargazerVisitsCard }) {
  return (
    <section className={v.card} aria-label="Посещения комнаты">
      <CardHead icon={<DoorOpen size={15} />} title={card.room} meta={formatPeriod(card.since, card.until)} />
      {card.people.length ? (
        <ul className={v.rows}>
          {card.people.map((person) => (
            <li key={`${person.name}-${person.first_at}`} className={v.row}>
              <span className={v.rowMain}>
                <b>{person.name}</b>
                {!!person.rooms.length && <small>{person.rooms.join(", ")}</small>}
              </span>
              <span className={v.rowSide}>
                {formatMoment(person.first_at, card.since === card.until && !!card.since)}
                {" – "}
                {person.now ? <span className={v.liveTag}>в комнате</span> : formatMoment(person.last_at, true)}
              </span>
              <span className={v.rowSide}>
                {plural(person.visits, "визит", "визита", "визитов")} · {formatMinutes(person.minutes)}
              </span>
            </li>
          ))}
        </ul>
      ) : <p className={v.cardEmpty}>Никто не заходил.</p>}
    </section>
  );
}

function RecordingsCard({ card, actions }: { card: StargazerRecordingsCard; actions: CardActions }) {
  return (
    <section className={v.card} aria-label="Записи встреч">
      <CardHead icon={<Mic size={15} />} title={plural(card.items.length, "запись", "записи", "записей") + (card.more ? "+" : "")}
        meta={formatPeriod(card.since, card.until)} />
      {card.items.length ? (
        <ul className={v.rows}>
          {card.items.map((item) => (
            <li key={item.id} className={v.row}>
              <span className={v.rowMain}>
                <b>{item.title}</b>
                <small>
                  {item.room} · {formatMoment(item.started_at)}
                  {item.minutes != null && ` · ${formatMinutes(item.minutes)}`}
                  {!!item.participants.length && ` · ${plural(item.participants.length, "участник", "участника", "участников")}`}
                </small>
              </span>
              <span className={v.rowActions}>
                {item.recap && (
                  <button type="button" className={v.chipButton} onClick={() => actions.openRecap(item.id)}>
                    <FileText size={13} aria-hidden /> Итоги
                  </button>
                )}
                <button type="button" className={v.chipButton} onClick={() => actions.openMessage(item.channel_id, item.message_id)}
                  title={item.files_deleted ? "Файлы записи удалены, сообщение осталось" : undefined}>
                  <PlayCircle size={13} aria-hidden /> {item.files_deleted ? "В чате" : "Открыть"}
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : <p className={v.cardEmpty}>Записей за этот период нет.</p>}
    </section>
  );
}

function MeetingCard({ card, actions }: { card: StargazerMeetingCard; actions: CardActions }) {
  const recapId = card.recording_id ?? card.room_recap_id;
  return (
    <section className={v.card} aria-label="Встреча">
      <CardHead icon={<CalendarDays size={15} />} title={card.title} meta={card.room} />
      <p className={v.facts}>
        <span><Clock size={13} aria-hidden /> {formatMoment(card.started_at)}{card.minutes != null && ` · ${formatMinutes(card.minutes)}`}</span>
        {card.transcript && <span className={v.liveTag}>есть расшифровка</span>}
      </p>
      {!!card.participants.length && (
        <div className={v.block}>
          <h5><Users size={13} aria-hidden /> {card.participants_source === "booking" ? "Приглашены" : "Участники"}</h5>
          <ul className={v.people}>
            {card.participants.map((name, index) => <li key={`${index}-${name}`}>{name}</li>)}
          </ul>
        </div>
      )}
      {card.recap ? (
        <div className={v.block}>
          <h5><FileText size={13} aria-hidden /> Итоги</h5>
          {card.recap.decisions && <p className={v.decisions}>{card.recap.decisions}</p>}
          {!!card.recap.actions.length && (
            <ul className={v.actions}>
              {card.recap.actions.map((action, index) => (
                <li key={`${index}-${action.title}`}>
                  {action.title}
                  {(action.assignee || action.due_on) && (
                    <small> — {[action.assignee, action.due_on && formatPeriod(action.due_on, action.due_on)].filter(Boolean).join(", ")}</small>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : <p className={v.cardEmpty}>Итоги к этой встрече ещё не написаны.</p>}
      <div className={v.cardFooter}>
        {card.recap && recapId && (
          <button type="button" className={v.chipButton}
            onClick={() => actions.openRecap(recapId, card.room_recap_id ? card.channel_id : undefined)}>
            <FileText size={13} aria-hidden /> Открыть итоги
          </button>
        )}
        {card.message_id && (
          <button type="button" className={v.chipButton} onClick={() => actions.openMessage(card.channel_id, card.message_id as string)}>
            <PlayCircle size={13} aria-hidden /> Запись в чате
          </button>
        )}
      </div>
      {!!card.others.length && <p className={v.cardHint}>Похожие встречи: {card.others.join(", ")}. Уточните название, если нужна другая.</p>}
    </section>
  );
}

function MembersCard({ card }: { card: StargazerMembersCard }) {
  return (
    <section className={v.card} aria-label="Новые участники">
      <CardHead icon={<UserPlus size={15} />} title={`+${card.count}`} meta={formatPeriod(card.since, card.until)} />
      <p className={v.facts}><span>Сейчас в Звезде {plural(card.total, "участник", "участника", "участников")}</span></p>
      {!!card.items.length && (
        <ul className={v.rows}>
          {card.items.map((item) => (
            <li key={`${item.name}-${item.joined_at}`} className={v.row}>
              <span className={v.rowMain}><b>{item.name}</b></span>
              <span className={v.rowSide}>{formatMoment(item.joined_at)}</span>
            </li>
          ))}
        </ul>
      )}
      {card.count > card.items.length && <p className={v.cardHint}>Показаны последние {card.items.length}.</p>}
    </section>
  );
}

function TaskTimeCard({ card }: { card: StargazerTaskTimeCard }) {
  return (
    <section className={v.card} aria-label="Списанное время">
      <CardHead icon={<Timer size={15} />} title={card.count ? `Списано ${formatMinutes(card.minutes)}` : "Списанное время"}
        meta={formatPeriod(card.since, card.until)} />
      {card.count ? (
        <>
          <ul className={v.rows}>
            {card.items.map((item, index) => (
              <li key={`${index}-${item.title}`} className={v.row}>
                <span className={v.rowMain}><b>{item.title}</b></span>
                <span className={v.rowSide}>
                  {formatMinutes(item.minutes)}{item.estimate_hours != null && ` из ${item.estimate_hours} ч`}
                </span>
              </li>
            ))}
          </ul>
          <div className={v.block}>
            <h5><Users size={13} aria-hidden /> Кто списывал</h5>
            <ul className={v.people}>
              {card.people.map((person, index) => <li key={`${index}-${person.name}`}>{person.name} · {formatMinutes(person.minutes)}</li>)}
            </ul>
          </div>
        </>
      ) : <p className={v.cardEmpty}>Время на задачи не списывали.</p>}
      {card.more && <p className={v.cardHint}>Показаны {card.items.length} из {plural(card.count, "задачи", "задач", "задач")}.</p>}
    </section>
  );
}

export default function StargazerCards({ cards, actions }: { cards: StargazerCard[]; actions: CardActions }) {
  return (
    <div className={v.cards}>
      {cards.map((card, index) => {
        switch (card.type) {
          case "visits": return <VisitsCard key={index} card={card} />;
          case "recordings": return <RecordingsCard key={index} card={card} actions={actions} />;
          case "meeting": return <MeetingCard key={index} card={card} actions={actions} />;
          case "members": return <MembersCard key={index} card={card} />;
          case "task_time": return <TaskTimeCard key={index} card={card} />;
          case "notice": return <p key={index} className={v.notice}><Info size={14} aria-hidden /> {card.text}</p>;
          default: return null;
        }
      })}
    </div>
  );
}
