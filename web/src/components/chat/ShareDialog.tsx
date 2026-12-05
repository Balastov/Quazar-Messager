import { useEffect, useState } from "react";
import { useChatStore } from "../../store/chat";
import { useUiStore } from "../../store/ui";
import { describeShare, TRAY_IMAGE, useShareStore } from "../../platform/androidShare";
import { openFromNotification } from "../../platform/androidPush";
import ChatDialog from "./ChatDialog";
import ChatPicker from "./ChatPicker";
import c from "../constellation/Constellation.module.css";

/** Прислали из другого приложения («Поделиться» на Android) — в какой чат это отправить. */
export default function ShareDialog() {
  const incoming = useShareStore((st) => st.incoming);
  const deliver = useShareStore((st) => st.deliver);
  const dismiss = useShareStore((st) => st.dismiss);
  const ensureSavedChat = useChatStore((st) => st.ensureSavedChat);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Чат выбрали прямо в окне «Поделиться» Android — открываем его, как только он есть в списке.
  // Нет такого (вышли из группы, другой аккаунт) — остаётся обычный выбор.
  const preset = useChatStore((st) => (incoming?.chatId ? st.chats.some((ch) => ch.id === incoming.chatId) : false));
  useEffect(() => {
    if (preset && incoming?.chatId) openWith(incoming.chatId);
  }, [preset, incoming]);
  if (!incoming || preset) return null;

  function openWith(target: string) {
    deliver(target);
    useUiStore.getState().setTab("chats");
    // Как нажатие на уведомление: чат выбран в окне Android ещё до того, как экран чатов
    // повесил обработчик «открыть чат», — тогда откроется, когда экран будет готов.
    openFromNotification({ kind: "message", chatId: target });
  }

  const pick = async (chatId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      openWith(chatId ?? (await ensureSavedChat()).id);
    } catch {
      setError("Не удалось открыть «Записную книжку»");
    } finally {
      setBusy(false);
    }
  };

  const sentAtOnce = incoming.files.some((f) => !TRAY_IMAGE.test(f.type));
  const summary = describeShare(incoming);
  return (
    <ChatDialog title="Отправить в…" onClose={dismiss}>
      {summary && <p className={c.hint}>{summary}</p>}
      {incoming.text && !/^https?:\/\/\S+$/.test(incoming.text) && (
        <p className={c.hint} style={{ whiteSpace: "pre-wrap", maxHeight: "4.5em", overflow: "hidden" }}>{incoming.text}</p>
      )}
      {incoming.skipped.length > 0 && (
        <div className={c.error}>
          Не добавлено (больше 50 МБ или не открылось): {incoming.skipped.join(", ")}
        </div>
      )}
      {incoming.files.length > 0 || incoming.text ? (
        <>
          <ChatPicker busy={busy} onPick={(id) => void pick(id)} autoFocus={false} />
          <p className={c.hint}>
            {sentAtOnce
              ? "Файлы отправятся, как только выберете чат. Текст и фото подождут в поле — можно дописать и нажать «Отправить»."
              : "Откроется чат: можно дописать сообщение и нажать «Отправить»."}
          </p>
        </>
      ) : null}
      {error && <div className={c.error}>{error}</div>}
    </ChatDialog>
  );
}
