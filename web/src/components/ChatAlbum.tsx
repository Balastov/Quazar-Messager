import { useState } from "react";
import { loadImageUrl } from "../attachments/cache";
import type { ImageRef } from "../attachments/image";
import ChatImage from "./ChatImage";
import ImageViewer from "./ImageViewer";
import s from "./ChatAlbum.module.css";

/**
 * Сколько из шести колонок сетки занимает каждая картинка: без пустых ячеек.
 * 2 и 4 — по две в ряд, 3 и 6 — по три, 5 — две сверху и три снизу.
 */
export function albumSpans(count: number): number[] {
  if (count === 5) return [3, 3, 2, 2, 2];
  const span = count === 2 || count === 4 ? 3 : 2;
  return Array.from({ length: count }, () => span);
}

/**
 * Несколько картинок одного сообщения — сеткой; одна — как обычно, по своим пропорциям.
 * Любое фото альбома открывается на весь экран, дальше листается свайпом или стрелками.
 */
export default function ChatAlbum({ chatId, images }: { chatId: string; images: ImageRef[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (images.length === 1) return <ChatImage chatId={chatId} image={images[0]} />;
  const spans = albumSpans(images.length);
  return (
    <>
      <div className={s.grid}>
        {images.map((image, i) => (
          <div key={image.id} className={s.cell} style={{ gridColumn: `span ${spans[i]}` }}>
            <ChatImage chatId={chatId} image={image} fill onOpen={() => setOpen(i)} />
          </div>
        ))}
      </div>
      {open !== null && (
        <ImageViewer
          count={images.length}
          start={open}
          load={(i) => loadImageUrl(chatId, images[i])}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
