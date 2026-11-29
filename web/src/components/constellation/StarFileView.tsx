import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { starsApi, type StarFile } from "../../api/stars";
import { saveBytes } from "../../attachments/file";
import { detectImageMime, imageBlob } from "../../attachments/image";
import { looksLikeVideo } from "../../attachments/video";
import FileCard from "../messages/FileCard";
import { VideoCover, VideoPlayer, type LoadVideo } from "../messages/VideoPlayer";
import ci from "../ChatImage.module.css";
import w from "./Work.module.css";
import { useBackButton } from "../../platform/backButton";

const PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
const urls = new Map<string, Promise<string>>();

/** Картинка (или обложка видео) из Спутника как blob: URL (тип — по самим байтам, не со слов отправителя). */
function loadPreview(starId: string, fileId: string, thumb = false): Promise<string> {
  const cacheKey = thumb ? `${fileId}:thumb` : fileId;
  let url = urls.get(cacheKey);
  if (!url) {
    url = (thumb ? starsApi.fileThumb(starId, fileId) : starsApi.downloadFile(starId, fileId)).then((bytes) => {
      const mime = detectImageMime(bytes);
      if (!mime) throw new Error("not an image");
      return URL.createObjectURL(imageBlob(bytes, mime));
    });
    url.catch(() => urls.delete(cacheKey));
    urls.set(cacheKey, url);
  }
  return url;
}

export async function downloadStarFile(starId: string, file: StarFile): Promise<void> {
  saveBytes(await starsApi.downloadFile(starId, file.id), file.name);
}

/** Сохранить по ссылке на час: браузер качает сам, сотни мегабайт не ложатся в память вкладки. */
async function saveByLink(starId: string, file: StarFile): Promise<void> {
  const a = document.createElement("a");
  a.href = await starsApi.fileLink(starId, file.id);
  a.download = file.name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Видео Спутника играет прямо с сервера по ссылке на час — с перемоткой, без загрузки целиком. */
export function starVideoLoader(starId: string, file: StarFile): LoadVideo {
  return async (onProgress) => {
    onProgress(null);
    return { url: await starsApi.fileLink(starId, file.id), save: () => saveByLink(starId, file) };
  };
}

export function isStarVideo(file: StarFile): boolean {
  return !!file.video || looksLikeVideo(file);
}

/** Видео в сообщении Спутника: обложка (у старых — карточка «▶ смотреть») и плеер на весь экран. */
function StarVideoView({ starId, file }: { starId: string; file: StarFile }) {
  const [open, setOpen] = useState(false);
  const [cover, setCover] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const hasThumb = !!file.video?.thumb;

  useEffect(() => {
    if (!hasThumb) return;
    let alive = true;
    loadPreview(starId, file.id, true)
      .then((u) => alive && setCover(u))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [starId, file.id, hasThumb]);

  const player = open && (
    <VideoPlayer name={file.name} size={file.size} load={starVideoLoader(starId, file)} onClose={() => setOpen(false)} />
  );
  if (!file.video || !hasThumb || failed) {
    return (
      <>
        <FileCard name={file.name} size={file.size} onDownload={() => saveByLink(starId, file)} onPlay={() => setOpen(true)} />
        {player}
      </>
    );
  }
  return (
    <>
      <VideoCover
        name={file.name}
        size={file.size}
        w={file.video.w}
        h={file.video.h}
        dur={file.video.dur}
        cover={cover}
        onOpen={() => setOpen(true)}
      />
      {player}
    </>
  );
}

/** Файл в сообщении Спутника: картинка — превью (по нажатию — крупно), видео — плеер, остальное — карточка. */
export default function StarFileView({ starId, file }: { starId: string; file: StarFile }) {
  if (isStarVideo(file)) return <StarVideoView starId={starId} file={file} />;
  return <StarFileOther starId={starId} file={file} />;
}

function StarFileOther({ starId, file }: { starId: string; file: StarFile }) {
  const image = file.mime.startsWith("image/") && file.size <= PREVIEW_MAX_BYTES;
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  useBackButton(() => setOpen(false), open);

  useEffect(() => {
    if (!image) return;
    let alive = true;
    loadPreview(starId, file.id)
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [starId, file.id, image]);

  if (!image || failed) {
    return <FileCard name={file.name} size={file.size} onDownload={() => downloadStarFile(starId, file)} />;
  }
  return (
    <div className={w.filePreview}>
      <button type="button" className={ci.thumb} onClick={() => url && setOpen(true)} aria-label={`Открыть ${file.name}`} disabled={!url}>
        {url ? <img src={url} alt={file.name} className={w.previewImg} /> : <span className={ci.spinner} />}
      </button>
      <button type="button" className={w.previewName} onClick={() => void downloadStarFile(starId, file)} title="Скачать">
        ⬇ {file.name}
      </button>
      {open &&
        url &&
        createPortal(
          <div className={ci.lightbox} data-qz-dark="" onClick={() => setOpen(false)} role="dialog" aria-label={file.name}>
            <img src={url} alt="" className={ci.full} />
          </div>,
          document.body
        )}
    </div>
  );
}
