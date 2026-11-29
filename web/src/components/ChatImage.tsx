import { useEffect, useState } from "react";
import { isAxiosError } from "axios";
import { createPortal } from "react-dom";
import { fitSize, type ImageRef } from "../attachments/image";
import { loadImageUrl } from "../attachments/cache";
import { stopMessageGestures } from "./messages/parts";
import s from "./ChatImage.module.css";
import { useBackButton } from "../platform/backButton";

const MAX_W = 320;
const MAX_H = 360;

interface Props {
  chatId: string;
  image: ImageRef;
  /** Свой способ скачать (картинки обращений в «Чёрной дыре»). */
  download?: () => Promise<Uint8Array>;
  /** Свои пределы размера превью. */
  maxW?: number;
  maxH?: number;
  /** Ячейка альбома: занимает её целиком, картинка обрезается по краям. */
  fill?: boolean;
  /** Своё открытие на весь экран (альбом листается целиком) вместо одиночного просмотра. */
  onOpen?: () => void;
}

/** Картинка из сообщения: скачивает шифротекст, расшифровывает, по клику — на весь экран. */
export default function ChatImage({ chatId, image, download, maxW = MAX_W, maxH = MAX_H, fill = false, onOpen }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<"expired" | "error" | null>(null);
  const [open, setOpen] = useState(false);
  const fitted = fitSize(image.w, image.h, maxW, maxH);
  const box = fill ? { width: "100%", height: "100%" } : fitted;

  useEffect(() => {
    let alive = true;
    setFailed(null);
    loadImageUrl(chatId, image, download)
      .then((u) => alive && setUrl(u))
      .catch((err) => {
        // 404 — сервер удалил картинку по сроку хранения (30 дней).
        if (alive) setFailed(isAxiosError(err) && err.response?.status === 404 ? "expired" : "error");
      });
    return () => {
      alive = false;
    };
  }, [chatId, image.id, image.key]);

  useBackButton(() => setOpen(false), open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (failed) {
    return (
      <div className={s.failed} style={fill ? box : { width: fitted.width, height: Math.min(fitted.height, 120) }}>
        {failed === "expired" ? "Фото удалено — они хранятся 30 дней" : "Картинка недоступна"}
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        className={s.thumb}
        style={{ width: box.width, height: box.height }}
        onClick={() => url && (onOpen ? onOpen() : setOpen(true))}
        aria-label="Открыть картинку"
        disabled={!url}
      >
        {url ? <img src={url} alt="" className={s.img} /> : <span className={s.spinner} />}
      </button>
      {open &&
        url &&
        createPortal(
          <div className={s.lightbox} data-qz-dark="" onClick={() => setOpen(false)} role="dialog" aria-label="Картинка" {...stopMessageGestures}>
            <img src={url} alt="" className={s.full} />
          </div>,
          document.body
        )}
    </>
  );
}
