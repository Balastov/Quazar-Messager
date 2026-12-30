import type { GuideRoom, QueueEntry } from "../../../api/guide";
import { publicOrigin } from "../../../platform/desktop";
import { apiError } from "../rules";
import { mskDay, mskMinutes, clock, MSK_ZONE } from "../calendar";

/** Почему человек в Очереди — под его именем. */
export function queueText(q: QueueEntry, now = Date.now()): string {
  if (q.link_of) return `новое устройство · по ссылке «${q.link_of}»`;
  if (!q.known) return "был на одной встрече, пришёл снова";
  if (q.reason === "schedule") {
    const at = q.starts_at ? Date.parse(q.starts_at) : now;
    return `по графику, ${at > now ? "в" : "с"} ${clock(mskMinutes(at))}`;
  }
  if (q.reason === "returning") return "не по графику · вернулся на встречу";
  if (q.reason === "again") return "не по графику · встреча сегодня уже была";
  return "не по графику";
}

/** Жёлтая рамка: пришёл не по графику или неизвестно кто. */
export const offSchedule = (q: QueueEntry) => !q.known || q.reason !== "schedule";

/** «сегодня 14:00», «завтра 9:30», «5 янв., 10:00». */
export function when(iso: string, now = new Date()): string {
  const time = clock(mskMinutes(iso));
  const days = Math.round((Date.parse(mskDay(iso)) - Date.parse(mskDay(now))) / 86_400_000);
  if (days === 0) return `сегодня ${time}`;
  if (days === 1) return `завтра ${time}`;
  return `${new Date(iso).toLocaleDateString("ru-RU", { timeZone: MSK_ZONE, day: "numeric", month: "short" })}, ${time}`;
}

export function roomPlan(room: GuideRoom | undefined, now = Date.now()): string {
  const next = room?.next_meeting;
  if (!next) return "Без расписания";
  return Date.parse(next.starts_at) <= now ? `Сейчас, до ${clock(mskMinutes(next.ends_at))}` : when(next.starts_at, new Date(now));
}

export const personLink = (code: string) => `${publicOrigin()}/visit/${code}`;

export const problem = (err: unknown, fallback: string) =>
  err instanceof Error && !("isAxiosError" in err) ? err.message : apiError(err, fallback);
