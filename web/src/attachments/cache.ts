/** Расшифрованные картинки и голосовые как blob: URL — одна загрузка на вложение за сессию. */
import { attachmentsApi } from "../api/attachments";
import { decryptFile, detectImageMime, imageBlob, type ImageRef } from "./image";
import { detectVideoMime } from "./video";
import { detectVoiceMime, type VoiceRef } from "./voice";

const urls = new Map<string, Promise<string>>();

/** Своя только что отправленная картинка — показываем сразу, без скачивания. */
export function seedImageUrl(id: string, bytes: Uint8Array, mime: string): void {
  urls.set(id, Promise.resolve(URL.createObjectURL(imageBlob(bytes, mime))));
}

/** download — свой способ скачать шифротекст (картинки обращений в «Чёрной дыре»). */
export function loadImageUrl(
  chatId: string,
  ref: ImageRef,
  download: () => Promise<Uint8Array> = () => attachmentsApi.download(chatId, ref.id)
): Promise<string> {
  let url = urls.get(ref.id);
  if (!url) {
    url = download().then((blob) => {
      const bytes = decryptFile(blob, ref.key);
      // Тип берём из самих байтов, а не из сообщения: blob: URL не станет HTML/SVG.
      const mime = bytes && detectImageMime(bytes);
      if (!bytes || !mime) throw new Error("Не удалось расшифровать картинку");
      return URL.createObjectURL(imageBlob(bytes, mime));
    });
    url.catch(() => urls.delete(ref.id));
    urls.set(ref.id, url);
  }
  return url;
}

/** Своё только что записанное голосовое — играем сразу, без скачивания. */
export function seedVoiceUrl(id: string, bytes: Uint8Array, mime: string): void {
  urls.set(id, Promise.resolve(URL.createObjectURL(imageBlob(bytes, mime))));
}

export function loadVoiceUrl(chatId: string, ref: VoiceRef): Promise<string> {
  let url = urls.get(ref.id);
  if (!url) {
    url = attachmentsApi.download(chatId, ref.id).then((blob) => {
      const bytes = decryptFile(blob, ref.key);
      // Тип — по самим байтам: blob: URL не станет ничем, кроме звука.
      const mime = bytes && detectVoiceMime(bytes);
      if (!bytes || !mime) throw new Error("Не удалось расшифровать голосовое");
      return URL.createObjectURL(imageBlob(bytes, mime));
    });
    url.catch(() => urls.delete(ref.id));
    urls.set(ref.id, url);
  }
  return url;
}

/** Расшифрованное видео: blob: URL для плеера и сами байты для «Сохранить». */
export interface VideoBlob {
  /** null — расшифровалось, но это не MP4/MOV/WebM: файл можно только сохранить. */
  url: string | null;
  blob: Blob;
}

/** Видео бывает до 50 МБ — держим в памяти только последнее открытое. */
let lastVideo: { id: string; video: Promise<VideoBlob> } | null = null;

function keepVideo(id: string, video: Promise<VideoBlob>): Promise<VideoBlob> {
  const prev = lastVideo;
  lastVideo = { id, video };
  if (prev) void prev.video.then((v) => v.url && URL.revokeObjectURL(v.url), () => undefined);
  video.catch(() => {
    if (lastVideo?.video === video) lastVideo = null;
  });
  return video;
}

/** Своё только что отправленное видео — откроется сразу, без скачивания (File уже Blob). */
export function seedVideo(id: string, file: Blob, mime: string): void {
  const blob = file.type === mime ? file : new Blob([file], { type: mime });
  keepVideo(id, Promise.resolve({ url: URL.createObjectURL(blob), blob }));
}

/** Скачать, расшифровать и подготовить к показу. */
export function loadVideo(
  chatId: string,
  ref: { id: string; key: string },
  onProgress?: (loaded: number, total: number) => void,
  onDecrypting?: () => void
): Promise<VideoBlob> {
  if (lastVideo?.id === ref.id) return lastVideo.video;
  return keepVideo(
    ref.id,
    attachmentsApi.download(chatId, ref.id, onProgress).then(async (cipher) => {
      onDecrypting?.();
      // Дать браузеру нарисовать «Расшифровываем…»: расшифровка 50 МБ занимает заметное время.
      await new Promise((r) => setTimeout(r, 30));
      const bytes = decryptFile(cipher, ref.key);
      if (!bytes) throw new Error("Не удалось расшифровать видео");
      const mime = detectVideoMime(bytes);
      if (!mime) return { url: null, blob: imageBlob(bytes, "application/octet-stream") };
      const blob = imageBlob(bytes, mime);
      return { url: URL.createObjectURL(blob), blob };
    })
  );
}
