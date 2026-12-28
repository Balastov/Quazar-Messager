import type { Reminder, ReminderTarget } from "../../api/messages";
import { AlarmClock, AlarmClockOff } from "lucide-react";
import { formatAhead } from "../../chat/when";
import { notifyInfo } from "../../notifications/notify";
import { useRemindersStore } from "../../store/reminders";
import { apiError } from "../constellation/rules";
import type { MenuAction } from "../messages/MessageMenu";
import WhenDialog from "./WhenDialog";

/** Пункты меню сообщения: «Напомнить…», а если напоминание уже стоит — перенести или убрать. */
export function reminderActions(
  existing: Reminder | undefined,
  open: () => void,
  onError: (text: string) => void,
): MenuAction[] {
  if (!existing) return [{ icon: <AlarmClock size={18} />, label: "Напомнить…", onClick: open }];
  return [
    { icon: <AlarmClock size={18} />, label: `Напомню ${formatAhead(existing.remind_at)} — перенести…`, onClick: open },
    {
      icon: <AlarmClockOff size={18} />, label: "Не напоминать",
      onClick: () => void useRemindersStore.getState().cancel(existing.id)
        .then(() => notifyInfo({ title: "Напоминание снято", body: "Об этом сообщении не напомним" }))
        .catch((err) => onError(apiError(err, "Не удалось снять напоминание"))),
    },
  ];
}

/** «Когда напомнить?» — быстрые варианты (завтра, в пятницу, через неделю…) или своя дата. */
export function ReminderDialog({ target, existing, onClose }: {
  target: ReminderTarget;
  existing?: Reminder;
  onClose: () => void;
}) {
  return (
    <WhenDialog
      title={existing ? "Перенести напоминание" : "Напомнить о сообщении"}
      hint={
        existing
          ? `Сейчас напомним ${formatAhead(existing.remind_at)}. Выберите другое время.`
          : "Придёт уведомление на все ваши устройства, а по нажатию откроется это сообщение."
      }
      onPick={async (at) => {
        try {
          await useRemindersStore.getState().set(target, at);
        } catch (err) {
          throw new Error(apiError(err, "Не получилось — попробуйте ещё раз"));
        }
        notifyInfo({ title: "Напомним", body: formatAhead(at) });
      }}
      onClose={onClose}
    />
  );
}
