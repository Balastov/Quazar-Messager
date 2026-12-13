/** Человеческие строки журнала Звезды (действия — backend/app/core/star_audit.py). */
import type { AuditEntry } from "../../api/stars";
import { ROLE_LABEL } from "./rules";
import { displayName } from "../../utils/profile";

const TIMEOUT_LABEL: Record<number, string> = { 5: "5 минут", 60: "1 час", 1440: "1 день", 10080: "1 неделю" };

const AGENT_ACTIONS: Record<string, string> = {
  booking: "забронировал(а) комнату",
  booking_cancelled: "отменил(а) бронь",
  invite: "позвал(а) человека в комнату",
  guest_link: "создал(а) гостевую ссылку",
  task: "создал(а) задачу",
  task_updated: "изменил(а) задачу",
  recap: "подвёл(а) итоги встречи",
};

/** Строка журнала; действие через ИИ-агента — с подписью «через ИИ-агента «Имя»». */
export function auditText(e: AuditEntry, nameOf: typeof displayName = displayName): string {
  const d = e.details as Record<string, unknown>;
  const agent = typeof d.agent === "string" ? ` — через ИИ-агента «${d.agent}»` : "";
  if (e.action === "agent_action") {
    const who = nameOf(e.actor) ?? "Кто-то";
    const what = AGENT_ACTIONS[String(d.what)] ?? String(d.what);
    return `${who} ${what}${typeof d.title === "string" ? ` «${d.title}»` : ""}${agent}`;
  }
  return auditLine(e, nameOf) + agent;
}

function auditLine(e: AuditEntry, nameOf: typeof displayName): string {
  const who = nameOf(e.actor) ?? "Кто-то";
  const whom = nameOf(e.target) ?? "участника";
  const d = e.details as Record<string, unknown>;
  const channel = typeof d.name === "string" ? `«${d.name}»` : "";
  switch (e.action) {
    case "kick":
      return `${who} выгнал(а) ${whom}`;
    case "ban":
      return `${who} заблокировал(а) ${whom}`;
    case "unban":
      return `${who} разблокировал(а) ${whom}`;
    case "role":
      return `${who} сменил(а) роль ${whom}: ${ROLE_LABEL[d.before as keyof typeof ROLE_LABEL] ?? d.before} → ${ROLE_LABEL[d.after as keyof typeof ROLE_LABEL] ?? d.after}`;
    case "pseudonym":
      return d.after ? `${who} сменил(а) псевдоним ${whom}: «${d.after}»` : `${who} убрал(а) псевдоним ${whom}`;
    case "timeout":
      return d.minutes
        ? `${who} дал(а) ${whom} тайм-аут на ${TIMEOUT_LABEL[d.minutes as number] ?? `${d.minutes} мин`}`
        : `${who} снял(а) тайм-аут с ${whom}`;
    case "message_delete":
      return `${who} удалил(а) сообщение ${whom}${d.text ? `: «${String(d.text).slice(0, 80)}»` : ""}`;
    case "file_delete":
      return `${who} удалил(а) файл ${whom}${d.text ? `: «${String(d.text).slice(0, 80)}»` : ""}`;
    case "channel_create":
      return `${who} создал(а) канал ${channel}`;
    case "channel_update":
      return `${who} изменил(а) канал ${channel}`;
    case "channel_delete":
      return `${who} удалил(а) канал ${channel}`;
    case "workflow": {
      const wf = typeof d.name === "string" ? `«${d.name}»` : "";
      return d.op === "delete" ? `${who} удалил(а) сценарий ${wf}` : `${who} создал(а) сценарий ${wf}`;
    }
    case "bot": {
      const bot = typeof d.name === "string" ? `«${d.name}»` : "";
      if (d.op === "delete") return `${who} удалил(а) бота ${bot}`;
      if (d.op === "secrets") return `${who} выпустил(а) новый токен бота ${bot}`;
      return `${who} создал(а) бота ${bot}`;
    }
    case "channel_share": {
      const where = typeof d.channel === "string" ? `«${d.channel}»` : "";
      const star = typeof d.star === "string" ? `«${d.star}»` : "другой Звезде";
      return d.op === "remove"
        ? `Общий Спутник ${where} отключён от ${star} (${who})`
        : `${who} подключил(а) Спутник ${where} к Звезде ${star}`;
    }
    case "permissions":
      return `${who} изменил(а) права ролей`;
    case "settings":
      return `${who} изменил(а) правила и настройки сообщества`;
    case "tag":
      if (d.op === "create") return `${who} создал(а) роль «${d.name}»`;
      if (d.op === "delete") return `${who} удалил(а) роль «${d.name}»`;
      return d.op === "give" ? `${who} выдал(а) ${whom} роль «${d.name}»` : `${who} снял(а) с ${whom} роль «${d.name}»`;
    case "transfer":
      return `${who} передал(а) Звезду ${whom}`;
    case "webhook":
      return d.op === "delete" ? `${who} удалил(а) интеграцию «${d.name}»` : `${who} подключил(а) интеграцию «${d.name}»`;
    default:
      return `${who}: ${e.action}`;
  }
}
