import type { BitrixStatus } from "../../api/starTasks";
import t from "./StarTasks.module.css";

const text = {
  unsent: "В Б24 не отправляли",
  queued: "Ожидает отправки в Б24",
  sending: "Отправляется в Б24",
  sent: "Создана в Б24",
  failed: "Создание в Б24 не подтверждено",
};

export default function BitrixTaskStatus({ status, withText }: { status?: BitrixStatus | null; withText?: boolean }) {
  const state = status ?? "unsent";
  const label = text[state];
  return (
    <span className={t.bitrixStatus} data-state={state} title={label}>
      <span className={t.bitrixDot} role={withText ? undefined : "img"}
        aria-label={withText ? undefined : label} aria-hidden={withText || undefined} />
      {withText && label}
    </span>
  );
}
