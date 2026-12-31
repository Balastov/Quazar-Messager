import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Paperclip, X } from "lucide-react";
import { type ChatSource, type GuestMessage } from "../api/guestChat";
import { MAX_FILE_BYTES, saveLink } from "../attachments/file";
import { MAX_IMAGE_BYTES } from "../attachments/image";
import ImageViewer from "../components/ImageViewer";
import LinkifiedText from "../components/LinkifiedText";
import { IconSend } from "../components/icons";
import { apiError, formatTime } from "../components/constellation/rules";
import Button from "../components/ui/Button";
import FileCard from "../components/messages/FileCard";
import FormattedText from "../components/messages/FormattedText";
import c from "../components/constellation/Constellation.module.css";
import s from "./GuestChat.module.css";

const OPEN_MS = 3000;
const CLOSED_MS = 6000;
const IMAGES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

function readSeen(key?: string): string {
  try {
    return (key && localStorage.getItem(key)) || "";
  } catch {
    return "";
  }
}

/** Новая последняя страница поверх показанного: удалённое исчезает, загруженное раньше остаётся. */
export function mergePage(shown: GuestMessage[], page: GuestMessage[], more: boolean): GuestMessage[] {
  const from = page[0]?.created_at;
  const next = more && from ? [...shown.filter((m) => m.created_at < from), ...page] : page;
  return JSON.stringify(shown) === JSON.stringify(next) ? shown : next;
}

/**
 * Переписка гостя: у него нет ни аккаунта, ни своего канала событий, поэтому спрашиваем сервер
 * раз в несколько секунд. Новые считаем непрочитанными, пока панель закрыта.
 */
export function useGuestChat(source: ChatSource | null, open: boolean) {
  const [messages, setMessages] = useState<GuestMessage[]>([]);
  const [more, setMore] = useState(false);
  // Прочитано по это время включительно.
  const [seen, setSeen] = useState("");
  const now = useRef(source);
  now.current = source;
  const paged = useRef(false);

  const refresh = useCallback(async () => {
    if (!source) return;
    try {
      const page = await source.list();
      if (now.current !== source) return;
      setMessages((shown) => mergePage(shown, page.messages, page.more));
      if (!paged.current || !page.more) setMore(page.more);
    } catch {
      // Нет сети или сервер ещё не узнал о входе — спросим в следующий раз.
    }
  }, [source]);

  const earlier = async () => {
    if (!source || !messages.length) return;
    const page = await source.list(messages[0].created_at);
    if (now.current !== source) return;
    paged.current = true;
    setMore(page.more);
    setMessages((shown) => {
      const ids = new Set(shown.map((m) => m.id));
      return [...page.messages.filter((m) => !ids.has(m.id)), ...shown];
    });
  };

  useEffect(() => {
    // Вышел или открыл другую Комнату — прежняя переписка закрыта и на экране.
    setMessages([]);
    setMore(false);
    paged.current = false;
    setSeen(readSeen(source?.seenKey));
  }, [source]);

  useEffect(() => {
    if (!source) return;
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
  }, [source, open, refresh]);

  const last = messages[messages.length - 1]?.created_at;
  useEffect(() => {
    if (!open || !last) return;
    setSeen(last);
    try {
      if (source?.seenKey) localStorage.setItem(source.seenKey, last);
    } catch {
      // Приватный режим — помним, пока открыта страница.
    }
  }, [open, last, source]);

  const unread = open ? 0 : messages.filter((m) => !m.mine && m.created_at > seen).length;
  return { messages, unread, refresh, more, earlier };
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

export default function GuestChat({ source, chat, note, onClose }: {
  source: ChatSource;
  chat: ReturnType<typeof useGuestChat>;
  /** Что здесь видно — одной строкой над перепиской. */
  note: string;
  onClose: () => void;
}) {
  const { messages, refresh, more, earlier } = chat;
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

  const run = async (job: () => Promise<unknown>, fallback: string, sent = true) => {
    setBusy(true);
    setError(null);
    try {
      await job();
      if (sent) {
        atBottom.current = true;
        void refresh();
      }
    } catch (err) {
      setError(apiError(err, fallback));
    }
    setBusy(false);
  };

  // Подгрузили раньшее — читаемое остаётся на месте.
  const showEarlier = () => void run(async () => {
    const el = feed.current;
    const below = el ? el.scrollHeight - el.scrollTop : 0;
    await earlier();
    requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - below; });
  }, "Не удалось загрузить. Попробуйте ещё раз.", false);

  const send = () => {
    const clean = text.trim();
    if (!clean || busy) return;
    void run(async () => {
      await source.send(clean);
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
          const done = await source.upload(file, (share) => setUpload({ name: file.name, share }));
          await source.send("", done);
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
        {more ? <Button look="quiet" disabled={busy} onClick={showEarlier}>Показать раньше</Button> : <p className={s.note}>{note}</p>}
        {messages.map((m) => (
          <div key={m.id} className={m.mine ? `${s.message} ${s.mine}` : s.message}>
            {!m.mine && <span className={s.author}>{m.author}</span>}
            {m.reply_to && <span className={s.quote}><b>{m.reply_to.author}</b> {m.reply_to.text}</span>}
            {m.file && <GuestFile source={source} message={m} />}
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

function GuestFile({ source, message }: { source: ChatSource; message: GuestMessage }) {
  const file = message.file!;
  const image = IMAGES.includes(file.mime) && file.size <= MAX_IMAGE_BYTES;
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!image) return;
    let active = true;
    source.fileLink(file.id).then((link) => { if (active) setUrl(link); }).catch(() => { if (active) setBroken(true); });
    return () => { active = false; };
  }, [source, file.id, image]);

  if (!image || broken) {
    return <FileCard name={file.name} size={file.size} tone={message.mine ? "own" : "other"}
      onDownload={async () => saveLink(await source.fileLink(file.id), file.name)} />;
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
