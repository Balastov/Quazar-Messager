import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Paperclip, X } from "lucide-react";
import { guestChatApi, type GuestKey, type GuestMessage } from "../api/guestChat";
import { MAX_FILE_BYTES, saveLink } from "../attachments/file";
import { MAX_IMAGE_BYTES } from "../attachments/image";
import ImageViewer from "../components/ImageViewer";
import LinkifiedText from "../components/LinkifiedText";
import { IconSend } from "../components/icons";
import { apiError, formatTime } from "../components/constellation/rules";
import FileCard from "../components/messages/FileCard";
import FormattedText from "../components/messages/FormattedText";
import c from "../components/constellation/Constellation.module.css";
import s from "./GuestChat.module.css";

const OPEN_MS = 3000;
const CLOSED_MS = 6000;
const IMAGES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

/**
 * Переписка гостя: у него нет ни аккаунта, ни своего канала событий, поэтому спрашиваем сервер
 * раз в несколько секунд. Новые считаем непрочитанными, пока панель закрыта.
 */
export function useGuestChat(code: string, me: GuestKey | null, open: boolean) {
  const [messages, setMessages] = useState<GuestMessage[]>([]);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const meNow = useRef(me);
  meNow.current = me;

  const refresh = useCallback(async () => {
    if (!me) return;
    try {
      const next = await guestChatApi.list(code, me);
      if (meNow.current === me) setMessages((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch {
      // Нет сети или сервер ещё не узнал о входе — спросим в следующий раз.
    }
  }, [code, me]);

  useEffect(() => {
    if (!me) {
      // Вышел — переписка закрыта и у него на экране.
      setMessages([]);
      setSeen(new Set());
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      await refresh();
      if (!stopped) timer = setTimeout(() => void tick(), open ? OPEN_MS : CLOSED_MS);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [me, open, refresh]);

  useEffect(() => {
    if (open) setSeen(new Set(messages.map((m) => m.id)));
  }, [open, messages]);

  const unread = open ? 0 : messages.filter((m) => !m.mine && !seen.has(m.id)).length;
  return { messages, unread, refresh };
}

/** Во весь экран показывают один элемент — панель чата должна быть внутри него. */
function usePortalRoot(): Element {
  const [root, setRoot] = useState<Element>(() => document.fullscreenElement ?? document.body);
  useEffect(() => {
    const sync = () => setRoot(document.fullscreenElement ?? document.body);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  return root;
}

export default function GuestChat({ code, me, messages, refresh, onClose }: {
  code: string;
  me: GuestKey;
  messages: GuestMessage[];
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const root = usePortalRoot();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [upload, setUpload] = useState<{ name: string; share: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const feed = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const atBottom = useRef(true);
  const last = messages[messages.length - 1]?.id;

  useEffect(() => {
    if (atBottom.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [last, root]);

  const run = async (job: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await job();
      atBottom.current = true;
      void refresh();
    } catch (err) {
      setError(apiError(err, fallback));
    }
    setBusy(false);
  };

  const send = () => {
    const clean = text.trim();
    if (!clean || busy) return;
    void run(async () => {
      await guestChatApi.send(code, me, clean);
      setText("");
    }, "Сообщение не отправилось. Попробуйте ещё раз.");
  };

  const attach = (files: File[]) => {
    if (!files.length || busy) return;
    const big = files.find((file) => file.size > MAX_FILE_BYTES);
    if (big) {
      setError(`Файл «${big.name}» больше ${MAX_FILE_BYTES / 1024 / 1024} МБ`);
      return;
    }
    void run(async () => {
      try {
        for (const file of files) {
          setUpload({ name: file.name, share: 0 });
          const done = await guestChatApi.upload(code, me, file, (share) => setUpload({ name: file.name, share }));
          await guestChatApi.send(code, me, "", done);
        }
      } finally {
        setUpload(null);
      }
    }, "Файл не отправился. Попробуйте ещё раз.");
  };

  return createPortal(
    <aside className={s.panel} aria-label="Чат Комнаты">
      <header className={s.header}>
        <b>Чат Комнаты</b>
        <button type="button" className={c.iconBtn} onClick={onClose} aria-label="Скрыть чат" title="Скрыть чат">
          <X size={18} />
        </button>
      </header>
      <div ref={feed} className={s.feed} role="log" aria-label="Сообщения"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}>
        <p className={s.note}>Здесь видно только то, что написали, пока вы в Комнате.</p>
        {messages.map((m) => (
          <div key={m.id} className={m.mine ? `${s.message} ${s.mine}` : s.message}>
            {!m.mine && <span className={s.author}>{m.author}</span>}
            {m.reply_to && <span className={s.quote}><b>{m.reply_to.author}</b> {m.reply_to.text}</span>}
            {m.file && <GuestFile code={code} me={me} message={m} />}
            {m.text && <div className={s.text}>
              <FormattedText text={m.text} leaf={(chunk, key) => <LinkifiedText key={key} text={chunk} linkClassName={s.link} />} />
            </div>}
            <time className={s.time} dateTime={m.created_at}>{m.edited_at ? "изменено · " : ""}{formatTime(m.created_at)}</time>
          </div>
        ))}
      </div>
      {upload && <p className={s.note} role="status">«{upload.name}»: {upload.share < 1 ? `загружаем ${Math.round(upload.share * 100)}%` : "отправляем…"}</p>}
      {error && <p className={s.error} role="alert">{error}</p>}
      <form className={s.composer} onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input ref={picker} type="file" multiple hidden aria-label="Файлы для чата"
          onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <button type="button" className={c.iconBtn} disabled={busy} onClick={() => picker.current?.click()}
          aria-label="Прикрепить файл" title="Прикрепить файл">
          <Paperclip size={20} />
        </button>
        <textarea className={s.input} rows={1} value={text} maxLength={4000} placeholder="Сообщение" aria-label="Сообщение"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send();
          }} />
        <button type="submit" className={c.iconBtn} disabled={busy || !text.trim()} aria-label="Отправить" title="Отправить">
          <IconSend size={20} />
        </button>
      </form>
    </aside>,
    root,
  );
}

function GuestFile({ code, me, message }: { code: string; me: GuestKey; message: GuestMessage }) {
  const file = message.file!;
  const image = IMAGES.includes(file.mime) && file.size <= MAX_IMAGE_BYTES;
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!image) return;
    let active = true;
    guestChatApi.fileLink(code, me, file.id).then((link) => { if (active) setUrl(link); }).catch(() => { if (active) setBroken(true); });
    return () => { active = false; };
  }, [code, me, file.id, image]);

  if (!image || broken) {
    return <FileCard name={file.name} size={file.size} tone={message.mine ? "own" : "other"}
      onDownload={async () => saveLink(await guestChatApi.fileLink(code, me, file.id), file.name)} />;
  }
  return <>
    <button type="button" className={s.image} disabled={!url}
      onClick={() => {
        // Просмотр картинки живёт на странице: поверх показа на весь экран его не видно.
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        setOpen(true);
      }} aria-label={`Открыть картинку ${file.name}`}>
      {url && <img src={url} alt={file.name} onError={() => setBroken(true)} />}
    </button>
    {open && url && <ImageViewer count={1} start={0} load={async () => url} onClose={() => setOpen(false)} />}
  </>;
}
