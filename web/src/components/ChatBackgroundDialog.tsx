import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadImageUrl } from "../attachments/cache";
import { AttachmentError } from "../attachments/image";
import { E2EError } from "../crypto/errors";
import { useChatStore } from "../store/chat";
import s from "./ChatBackgroundDialog.module.css";
import { useBackButton } from "../platform/backButton";
import PremiumBadge from "./premium/PremiumBadge";
import PremiumLockDialog from "./premium/PremiumLockDialog";
import { usePremiumActive } from "./premium/trial";

interface Props {
  chatId: string;
  isDirect: boolean;
  peerName: string;
  onClose: () => void;
}

const LOCK_TITLE = "Свой фон чата — с Premium";
const LOCK_TEXT = "Поставьте свою картинку фоном этого чата. Её сразу увидят все участники.";

/** Общий фон чата: ставит любой участник с Quazar Premium (убрать может любой), меняется сразу у всех. */
export default function ChatBackgroundDialog({ chatId, isDirect, peerName, onClose }: Props) {
  const background = useChatStore((st) => st.backgrounds[chatId]);
  const premium = usePremiumActive();
  const [locked, setLocked] = useState(false);
  const setChatBackground = useChatStore((st) => st.setChatBackground);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPreview(null);
    if (!background) return;
    let alive = true;
    loadImageUrl(chatId, background)
      .then((url) => alive && setPreview(url))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [chatId, background]);

  useBackButton(onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const apply = async (file: File | null) => {
    setBusy(true);
    setError(null);
    try {
      await setChatBackground(chatId, file);
    } catch (err) {
      setError(
        err instanceof AttachmentError || err instanceof E2EError
          ? err.message
          : "Не удалось сменить фон"
      );
    } finally {
      setBusy(false);
    }
  };

  // Без Premium и без фона — сразу окно «Это с Quazar Premium»; фон, который уже стоит, убрать можно.
  if (!premium && !background) {
    return <PremiumLockDialog title={LOCK_TITLE} text={LOCK_TEXT} onClose={onClose} onUpgraded={() => {}} />;
  }

  // В портале: стеклянные панели с backdrop-filter запирают position: fixed внутри себя.
  return createPortal(
    <div className={s.overlay} onClick={onClose}>
      <div className={s.panel} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Фон чата">
        <div className={s.header}>
          <h3 className={s.title}>Фон чата</h3>
          <button type="button" className={s.close} onClick={onClose} aria-label="Закрыть">
            ✕
          </button>
        </div>

        <div
          className={s.preview}
          style={preview ? { backgroundImage: `url(${JSON.stringify(preview)})` } : undefined}
        >
          {!background && <span className={s.previewText}>Сейчас — ваш фон приложения</span>}
        </div>

        <p className={s.hint}>
          {isDirect
            ? `Фон общий: ${peerName} увидит его сразу. Картинка зашифрована, как и сообщения.`
            : "Фон общий: его сразу увидят все участники группы."}
        </p>
        {error && <p className={s.error}>{error}</p>}

        <div className={s.actions}>
          <button
            type="button"
            className={s.primary}
            disabled={busy}
            onClick={() => (premium ? fileRef.current?.click() : setLocked(true))}
          >
            {!premium && <PremiumBadge size={14} filled />}{" "}
            {busy ? "Сохраняем…" : background ? "Выбрать другую картинку" : "Выбрать картинку"}
          </button>
          {background && (
            <button type="button" className={s.secondary} disabled={busy} onClick={() => void apply(null)}>
              Убрать фон
            </button>
          )}
        </div>
        {!premium && <p className={s.hint}>Поставить свой фон можно с Quazar Premium. Убрать нынешний может любой участник.</p>}
        {locked && <PremiumLockDialog title={LOCK_TITLE} text={LOCK_TEXT} onClose={() => setLocked(false)} onUpgraded={() => setLocked(false)} />}
        <input
          ref={fileRef}
          aria-label="Картинка для фона чата"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void apply(file);
          }}
        />
      </div>
    </div>,
    document.body
  );
}
