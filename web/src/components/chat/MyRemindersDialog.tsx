import { createPortal } from "react-dom";
import { AlarmClock } from "lucide-react";
import Mark from "../constellation/Mark";
import { useEffect, useState } from "react";
import type { Reminder } from "../../api/messages";
import { formatAhead } from "../../chat/when";
import { chatTitle, useChatStore } from "../../store/chat";
import { useRemindersStore } from "../../store/reminders";
import { messagePreview } from "../../store/stickers";
import { useStarsStore } from "../../store/stars";
import { useUiStore } from "../../store/ui";
import Dialog from "../constellation/Dialog";
import { apiError } from "../constellation/rules";
import s from "../constellation/Constellation.module.css";
import t from "../constellation/StarTasks.module.css";
import r from "./MyRemindersDialog.module.css";

/** «Мои напоминания»: что и когда напомнить, на всех устройствах. Открыть сообщение или снять. */
export default function MyRemindersDialog({ onClose }: { onClose: () => void }) {
  const items = useRemindersStore((st) => st.items);
  const loaded = useRemindersStore((st) => st.loaded);
  const chats = useChatStore((st) => st.chats);
  const messages = useChatStore((st) => st.messages);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const reload = () => {
    setLoadFailed(false);
    void useRemindersStore.getState().load().catch(() => setLoadFailed(true));
  };
  // Свежий список при каждом открытии: могло сработать или смениться на другом устройстве.
  useEffect(reload, []);

  const describe = (item: Reminder): { place: string; text: string } => {
    if (item.kind === "star") {
      return { place: [item.place, item.star_name].filter(Boolean).join(" · "), text: item.preview || "Сообщение" };
    }
    const chat = chats.find((c) => c.id === item.chat_id);
    const message = item.chat_id ? messages[item.chat_id]?.find((m) => m.id === item.message_id) : undefined;
    return { place: chatTitle(chat), text: message ? messagePreview(message.payload) : "Сообщение в чате" };
  };

  const open = async (item: Reminder) => {
    setError(null);
    try {
      if (item.kind === "chat" && item.chat_id) {
        const ui = useUiStore.getState();
        ui.setTab("chats");
        ui.setMobileChatOpen(true);
        await useChatStore.getState().openMessage(item.chat_id, item.message_id);
      } else if (item.star_id && item.channel_id) {
        await useStarsStore.getState().jumpTo({
          id: item.message_id, star_id: item.star_id, channel_id: item.channel_id, thread_id: item.thread_id,
        });
      }
      onClose();
    } catch (cause) {
      setError(apiError(cause, "Не удалось открыть сообщение — возможно, его удалили"));
    }
  };

  const cancel = (item: Reminder) => {
    setError(null);
    void useRemindersStore.getState().cancel(item.id).catch((cause) => setError(apiError(cause, "Не удалось снять напоминание")));
  };

  return createPortal(<Dialog title="Мои напоминания" wide onClose={onClose}>
    <p className={s.hint}>Поставить — «Напомнить…» в меню любого сообщения.</p>
    {error && <div role="alert" className={s.error}>{error}</div>}
    {loadFailed && <div role="alert" className={s.error}>Не удалось загрузить напоминания{" "}
      <button type="button" className={s.secondary} onClick={reload}>Повторить</button>
    </div>}
    {!loaded && !loadFailed && <div className={s.empty}>Загрузка…</div>}
    {loaded && items.length === 0 && <p className={s.hint}>Напоминаний нет.</p>}
    <ul className={t.list}>
      {items.map((item) => {
        const { place, text } = describe(item);
        return <li key={item.id} className={r.row}>
          <button type="button" className={t.task} onClick={() => void open(item)}>
            <span className={t.summary}>
              <span className={r.when}><Mark icon={AlarmClock} /> {formatAhead(item.remind_at)}</span>
              <span className={r.preview}>{text}</span>
              <span className={t.metadata}><span>{place}</span></span>
            </span>
          </button>
          <button type="button" className={s.secondary} onClick={() => cancel(item)} aria-label="Не напоминать">
            Убрать
          </button>
        </li>;
      })}
    </ul>
  </Dialog>, document.body);
}
