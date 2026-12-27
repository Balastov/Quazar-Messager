import { ChevronRight } from "lucide-react";
import type { AdminStats } from "../../api/admin";
import { holeSection, waiting, type HoleSection } from "./sections";
import s from "./BlackHole.module.css";

type Open = (section: HoleSection) => void;

/** «1 ждёт», «2 ждут», «21 ждёт». */
const wait = (count: number) => (count % 10 === 1 && count % 100 !== 11 ? "ждёт" : "ждут");

const WAITING: { id: HoleSection; hint: (count: number) => string }[] = [
  { id: "tickets", hint: () => "в очереди" },
  { id: "reports", hint: (count) => `${wait(count)} разбора` },
  { id: "news", hint: (count) => `${wait(count)} одобрения` },
];

/** «Обзор»: что ждёт владельца ресурса и сводка по ресурсу. Плитки ведут в свои разделы. */
export default function Overview({ stats, onOpen }: { stats: AdminStats | null; onOpen: Open }) {
  if (!stats) return <p className={s.empty} role="status">Загружаем сводку…</p>;
  return (
    <>
      <p className={s.hint}>Администрирование всего ресурса. Этот раздел видят только его владельцы.</p>
      <h3 className={s.sectionTitle}>Ждут вас</h3>
      <div className={s.waiting}>
        {WAITING.map(({ id, hint }) => {
          const { count, fresh } = waiting(id, stats);
          const { title, Icon } = holeSection(id);
          return (
            <button key={id} type="button" className={s.waitingTile} onClick={() => onOpen(id)}>
              <Icon size={20} className={s.waitingIcon} aria-hidden />
              <span className={s.waitingText}>
                <span className={s.name}>{title}</span>
                <span className={s.meta}>{count ? `${count.toLocaleString("ru-RU")} ${hint(count)}` : "Всё разобрано"}</span>
              </span>
              {fresh && <span className={s.waitingDot} role="img" aria-label="Есть новое" />}
              <ChevronRight size={18} className={s.waitingIcon} aria-hidden />
            </button>
          );
        })}
      </div>
      <h3 className={s.sectionTitle}>Ресурс сейчас</h3>
      <Numbers stats={stats} onOpen={onOpen} />
    </>
  );
}

/** Шесть чисел о ресурсе, ровными рядами по три. */
export function Numbers({ stats, onOpen }: { stats: AdminStats; onOpen: Open }) {
  const items: { label: string; value: number; open?: HoleSection }[] = [
    { label: "Пользователей", value: stats.users, open: "users" },
    { label: "Сейчас в сети", value: stats.online },
    { label: "Заблокировано", value: stats.blocked },
    { label: "Звёзд", value: stats.stars, open: "stars" },
    { label: "Чатов", value: stats.chats },
    { label: "Сообщений сегодня", value: stats.messages_today },
  ];
  return (
    <div className={s.numbers}>
      {items.map(({ label, value, open }) => {
        const inside = (
          <>
            <span className={s.statValue}>{value.toLocaleString("ru-RU")}</span>
            <span className={s.statLabel}>{label}</span>
          </>
        );
        return open ? (
          <button key={label} type="button" className={`${s.stat} ${s.statLink}`} onClick={() => onOpen(open)}>{inside}</button>
        ) : (
          <div key={label} className={s.stat}>{inside}</div>
        );
      })}
    </div>
  );
}
