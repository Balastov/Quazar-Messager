/**
 * Видео в чате — обычный файл «FILE1:» (attachments/file.ts) с необязательным полем video:
 * размеры, длительность и обложка — первый кадр, зашифрованный отдельным вложением как картинка.
 * Старые версии поле не знают и показывают карточку файла; видео без поля (отправленные раньше)
 * открываем по расширению имени.
 */
import { imageRef, type ImageRef } from "./image";

export interface VideoMeta {
  w: number;
  h: number;
  /** Длительность, секунды; 0 — неизвестна (так бывает у WebM из MediaRecorder). */
  dur: number;
  /** Обложка; нет — браузер отправителя не смог достать кадр. */
  thumb?: ImageRef;
  /** «Кружок» из приложения Quazar Next: показываем круглым и играем прямо в ленте. */
  round?: boolean;
}

const VIDEO_NAME_RE = /\.(mp4|m4v|mov|webm|mkv|3gp)$/i;

/** Похоже на видео по имени или типу со слов отправителя — стоит попробовать открыть плеером. */
export function looksLikeVideo(ref: { name: string; mime?: string }): boolean {
  return VIDEO_NAME_RE.test(ref.name) || /^video\//i.test(ref.mime ?? "");
}

/** Поле video из недоверенного JSON; null — нет или что-то не так (тогда это просто файл). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function videoMeta(raw: any): VideoMeta | null {
  const dim = (v: unknown) => Number.isFinite(v) && (v as number) > 0 && (v as number) <= 16384;
  if (!raw || !dim(raw.w) || !dim(raw.h)) return null;
  const dur = Number.isFinite(raw.dur) && raw.dur > 0 ? raw.dur : 0;
  const meta: VideoMeta = { w: Math.round(raw.w), h: Math.round(raw.h), dur };
  const thumb = raw.thumb ? imageRef(raw.thumb) : null;
  if (thumb) meta.thumb = thumb;
  if (raw.round === true) meta.round = true;
  return meta;
}

export type VideoMime = "video/mp4" | "video/webm";

/** Атомы, с которых начинаются MP4/MOV (у старых QuickTime-файлов бывает не ftyp). */
const MP4_ATOMS = ["ftyp", "moov", "mdat", "wide", "free", "skip"];

/**
 * Тип видео по сигнатуре; не видео — null. MOV отдаём как video/mp4: контейнер тот же,
 * а Chromium тип video/quicktime не берёт. Тип по байтам — чтобы blob: URL не стал HTML.
 */
export function detectVideoMime(bytes: Uint8Array): VideoMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "video/webm";
  const atom = String.fromCharCode(...bytes.slice(4, 8));
  return MP4_ATOMS.includes(atom) ? "video/mp4" : null;
}

/** Обложка не крупнее этого по длинной стороне. */
const THUMB_MAX = 480;

export interface VideoProbe {
  w: number;
  h: number;
  dur: number;
  /** JPEG-кадр; null — кадр достать не вышло. */
  thumb: { bytes: Uint8Array; w: number; h: number } | null;
}

function once(el: HTMLVideoElement, ok: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (fn: () => void) => {
      clearTimeout(timer);
      el.removeEventListener(ok, onOk);
      el.removeEventListener("error", onErr);
      fn();
    };
    const onOk = () => done(resolve);
    const onErr = () => done(() => reject(new Error("video error")));
    const timer = setTimeout(() => done(() => reject(new Error("video timeout"))), ms);
    el.addEventListener(ok, onOk);
    el.addEventListener("error", onErr);
  });
}

/**
 * Размеры, длительность и кадр для обложки — прямо из выбранного файла, на устройстве.
 * null — браузер такое видео не открывает (тогда уходит обычным файлом).
 */
export async function probeVideo(file: Blob, timeoutMs = 8000): Promise<VideoProbe | null> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    video.src = url;
    await once(video, "loadeddata", timeoutMs);
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return null;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    let thumb: VideoProbe["thumb"] = null;
    try {
      // Не самый первый кадр — он часто чёрный; но и не дальше секунды.
      const at = dur ? Math.min(1, dur / 4) : 0;
      if (at > 0) {
        video.currentTime = at;
        await once(video, "seeked", timeoutMs);
      }
      const scale = Math.min(1, THUMB_MAX / Math.max(w, h));
      const tw = Math.max(1, Math.round(w * scale));
      const th = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement("canvas");
      canvas.width = tw;
      canvas.height = th;
      canvas.getContext("2d")?.drawImage(video, 0, 0, tw, th);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.75));
      if (blob) thumb = { bytes: new Uint8Array(await blob.arrayBuffer()), w: tw, h: th };
    } catch {
      thumb = null;
    }
    return { w, h, dur, thumb };
  } catch {
    return null;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
