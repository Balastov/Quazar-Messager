import { useEffect, useMemo, useRef, useState } from "react";
import ChatDialog from "../chat/ChatDialog";
import { useChatStore } from "../../store/chat";
import { useToastStore } from "../../notifications/toastStore";
import { AttachmentError } from "../../attachments/image";
import { apiErrorText } from "../../utils/profile";
import {
  KINDS,
  MAX_TICKET_IMAGES,
  TICKET_TEXT_MAX,
  type TicketCard,
  type TicketKind,
} from "../../support/ticket";
import type { ImageRef } from "../../attachments/image";
import ChatImage from "../ChatImage";
import c from "../constellation/Constellation.module.css";
import KindIcon from "./KindIcon";
import s from "./Support.module.css";

const PLACEHOLDER: Record<TicketKind, string> = {
  idea: "Что хотелось бы добавить или сделать удобнее?",
  question: "Ваш вопрос",
  bug: "Что случилось и как это повторить? На каком устройстве и в каком браузере?",
};

/**
 * «Обратная связь»: предложение, вопрос или ошибка — команде Квазара. Обращение приходит
 * карточкой в чат с Quazar_Admin_bot, туда же — ответы и смена статуса. После отправки
 * чат не открывается сам: только всплывашка, по нажатию на неё — переход в чат.
 *
 * С editing — правка своего обращения из чата с ботом: тип, текст и картинки.
 */
export default function FeedbackDialog({
  onClose,
  editing,
  initial,
}: {
  onClose: () => void;
  editing?: { chatId: string; ticket: TicketCard };
  /** С чего начать новое обращение. */
  initial?: { kind: TicketKind; text: string };
}) {
  const createTicket = useChatStore((st) => st.createTicket);
  const editTicket = useChatStore((st) => st.editTicket);
  const [kind, setKind] = useState<TicketKind>(editing?.ticket.kind ?? initial?.kind ?? "idea");
  const [text, setText] = useState(editing?.ticket.text ?? initial?.text ?? "");
  // Прежние картинки обращения, которые человек оставил.
  const [kept, setKept] = useState<ImageRef[]>(editing?.ticket.images ?? []);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);

  const addFiles = (list: File[]) => {
    const images = list.filter((f) => f.type.startsWith("image/"));
    if (list.length && !images.length) {
      setError("Можно прикрепить только картинки: JPEG, PNG, GIF или WebP");
      return;
    }
    setError(null);
    setFiles((prev) => {
      const room = MAX_TICKET_IMAGES - kept.length;
      const next = [...prev, ...images];
      if (next.length > room) setError(`Не больше ${MAX_TICKET_IMAGES} картинок`);
      return next.slice(0, Math.max(0, room));
    });
  };

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await editTicket(editing.ticket.id, kind, text.trim(), kept, files);
        onClose();
        useToastStore.getState().push({ title: "Обращение исправлено", body: "Команда увидит новую версию" });
        return;
      }
      const ticket = await createTicket(kind, text.trim(), files);
      onClose();
      // В чат с ботом не переводим — человек остаётся там, где был. Всплывашка подтверждает
      // отправку; нажатие на неё по желанию откроет чат с карточкой обращения.
      useToastStore.getState().push({
        title: "Обращение отправлено",
        body: "Ответим в чате с Quazar_Admin_bot",
        chatId: ticket.chat_id,
      });
    } catch (err) {
      setError(
        err instanceof AttachmentError
          ? err.message
          : apiErrorText(err, editing ? "Не удалось сохранить — попробуйте ещё раз" : "Не удалось отправить — попробуйте ещё раз")
      );
      setBusy(false);
    }
  };

  return (
    <ChatDialog title={editing ? `Обращение №${editing.ticket.number}` : "Обратная связь"} onClose={onClose}>
      <div
        className={dragging ? `${s.form} ${s.formDrag}` : s.form}
        onPaste={(e) => {
          const pasted = Array.from(e.clipboardData.files);
          if (pasted.length) {
            e.preventDefault();
            addFiles(pasted);
          }
        }}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes("Files")) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          addFiles(Array.from(e.dataTransfer.files));
        }}
      >
        {editing ? (
          <p className={s.intro}>Исправьте обращение — команда увидит новую версию, прежняя останется в истории правок.</p>
        ) : (
          <p className={s.intro}>
            Расскажите команде Квазара, что улучшить, о чём спросить или что сломалось. Ответим в чате с{" "}
            <b>Quazar_Admin_bot</b>.
          </p>
        )}
        <div className={s.kinds} role="radiogroup" aria-label="Тип обращения">
          {KINDS.map((k) => (
            <button
              key={k.value}
              type="button"
              role="radio"
              aria-checked={kind === k.value}
              className={kind === k.value ? `${s.kind} ${s.kindOn}` : s.kind}
              onClick={() => setKind(k.value)}
              title={k.hint}
            >
              <span className={s.kindIcon} aria-hidden>
                <KindIcon kind={k.value} size={20} />
              </span>
              {k.label}
            </button>
          ))}
        </div>
        <textarea
          className={`${c.input} ${s.textarea}`}
          placeholder={PLACEHOLDER[kind]}
          maxLength={TICKET_TEXT_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
          }}
          autoFocus
        />
        <div className={s.images}>
          {editing &&
            kept.map((img) => (
              <div key={img.id} className={s.thumb}>
                <ChatImage chatId={editing.chatId} image={img} fill />
                <button
                  type="button"
                  className={s.thumbRemove}
                  aria-label="Убрать картинку"
                  onClick={() => setKept((prev) => prev.filter((k) => k.id !== img.id))}
                >
                  ✕
                </button>
              </div>
            ))}
          {previews.map((url, i) => (
            <div key={url} className={s.thumb}>
              <img src={url} alt="" />
              <button
                type="button"
                className={s.thumbRemove}
                aria-label="Убрать картинку"
                onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            </div>
          ))}
          {kept.length + files.length < MAX_TICKET_IMAGES && (
            <button type="button" className={s.addImage} onClick={() => fileInputRef.current?.click()}>
              <span aria-hidden>＋</span> Картинка
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/gif,image/webp"
            multiple
            hidden
            aria-label="Картинки к обращению"
            onChange={(e) => {
              addFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </div>
        <p className={s.note}>
          До {MAX_TICKET_IMAGES} картинок — можно вставить скриншот (Ctrl+V) или перетащить. Картинки хранятся 30 дней.
          Обращения читает команда Квазара, сквозного шифрования здесь нет — не присылайте пароли и коды.
        </p>
        {error && <div className={c.error}>{error}</div>}
        <div className={c.row} style={{ justifyContent: "flex-end" }}>
          <button type="button" className={c.secondary} onClick={onClose}>
            Отмена
          </button>
          <button type="button" className={c.primary} disabled={busy || !text.trim()} onClick={() => void submit()}>
            {editing ? (busy ? "Сохраняем…" : "Сохранить") : busy ? "Отправляем…" : "Отправить"}
          </button>
        </div>
      </div>
    </ChatDialog>
  );
}
