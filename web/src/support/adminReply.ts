/**
 * Ответ команды на обращение с вложениями (раздел «Обращения» в «Чёрной дыре»).
 *
 * Файлы шифруются так же, как в обычном чате, и загружаются в чат поддержки от имени бота
 * (POST /admin/tickets/{id}/attachments). Картинки уходят одним альбомом «IMG2:» с подписью —
 * текстом ответа, остальные файлы — отдельными сообщениями «FILE1:» перед ним.
 */
import { adminApi } from "../api/admin";
import { MAX_SOURCE_BYTES, prepareImage } from "../attachments/compress";
import { cleanFileName, encodeFile, fileTooLargeText, maxFileBytes } from "../attachments/file";
import {
  AttachmentError,
  MAX_ALBUM_IMAGES,
  detectImageMime,
  encodeAlbum,
  encryptFile,
  type ImageRef,
} from "../attachments/image";
import type { AdminTicketDetail } from "../api/admin";

/** Картинку показываем картинкой, если браузер её узнаёт; остальное — файлом. */
export function isReplyImage(file: File): boolean {
  return /^image\/(jpeg|png|gif|webp)$/.test(file.type);
}

async function uploadImage(ticketId: string, file: File): Promise<ImageRef> {
  if (file.size > MAX_SOURCE_BYTES) throw new AttachmentError(`«${file.name}»: картинка больше 50 МБ`);
  const source = new Uint8Array(await file.arrayBuffer());
  const sourceMime = detectImageMime(source);
  if (!sourceMime) throw new AttachmentError(`«${file.name}»: картинку не прочитать`);
  const { bytes, mime, w, h } = await prepareImage(source, sourceMime);
  const { blob, key } = encryptFile(bytes);
  const { id } = await adminApi.uploadTicketAttachment(ticketId, blob);
  return { id, key, mime, w, h, size: bytes.length };
}

async function uploadFile(ticketId: string, file: File, premium: boolean): Promise<string> {
  if (file.size > maxFileBytes(premium)) throw new AttachmentError(fileTooLargeText(premium, file.name));
  if (file.size === 0) throw new AttachmentError(`«${file.name}»: файл пустой`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { blob, key } = encryptFile(bytes);
  const { id } = await adminApi.uploadTicketAttachment(ticketId, blob);
  const payload = encodeFile({ id, key, name: cleanFileName(file.name), mime: file.type.slice(0, 127), size: bytes.length });
  await adminApi.replyTicket(ticketId, payload, [id]);
  return id;
}

/** Отправить ответ: файлы, затем картинки с текстом (или просто текст). Возвращает свежее обращение. */
export async function sendTicketReply(
  ticketId: string,
  text: string,
  files: File[],
  premium: boolean,
): Promise<AdminTicketDetail | null> {
  const images = files.filter(isReplyImage);
  const others = files.filter((f) => !isReplyImage(f));
  if (images.length > MAX_ALBUM_IMAGES) {
    throw new AttachmentError(`Не больше ${MAX_ALBUM_IMAGES} картинок в одном ответе`);
  }
  for (const file of others) await uploadFile(ticketId, file, premium);
  if (images.length) {
    const refs: ImageRef[] = [];
    for (const file of images) refs.push(await uploadImage(ticketId, file));
    return adminApi.replyTicket(ticketId, encodeAlbum(refs, text), refs.map((r) => r.id));
  }
  if (text) return adminApi.replyTicket(ticketId, text);
  return others.length ? adminApi.ticket(ticketId) : null;
}
