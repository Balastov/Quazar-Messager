/**
 * Сохранение файлов в приложении для Android (нативный модуль QuazarFiles, 3.4.0+).
 *
 * Встроенный браузер Android (WebView) молча игнорирует ссылки с атрибутом download — и blob:
 * расшифрованных вложений, и обычные: кнопка пишет «скачиваем…» и ничего не сохраняет. Поэтому в
 * приложении байты уходят в нативный модуль кусками в base64, он кладёт файл в «Загрузки» и
 * открывает его. Большие файлы по ссылке на час качает системный DownloadManager.
 */

export interface AndroidFilesPlugin {
  start(): Promise<{ id: string }>;
  append(options: { id: string; data: string }): Promise<void>;
  finish(options: { id: string; name: string; open?: boolean }): Promise<{ name: string }>;
  cancel(options: { id: string }): Promise<void>;
  fromUrl(options: { url: string; name: string }): Promise<void>;
}

interface CapacitorGlobal {
  getPlatform?(): string;
  Plugins?: { QuazarFiles?: AndroidFilesPlugin };
}

export function androidFilesPlugin(): AndroidFilesPlugin | undefined {
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (cap?.getPlatform?.() !== "android") return undefined;
  return cap.Plugins?.QuazarFiles;
}

/** Кусок, кратный 3: base64 каждого куска склеивается в base64 целого файла без «=» посередине. */
export const CHUNK_BYTES = 3 * 256 * 1024;

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Отдать байты модулю и сохранить в «Загрузки». */
export async function saveInAndroidApp(plugin: AndroidFilesPlugin, blob: Blob, name: string): Promise<void> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const { id } = await plugin.start();
  try {
    for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
      await plugin.append({ id, data: toBase64(bytes.subarray(offset, offset + CHUNK_BYTES)) });
    }
    await plugin.finish({ id, name });
  } catch (err) {
    await plugin.cancel({ id }).catch(() => undefined);
    throw err;
  }
}
