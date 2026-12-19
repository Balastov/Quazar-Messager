import { afterEach, describe, expect, it, vi } from "vitest";
import { ANDROID_APP_TOO_OLD, SaveError, saveBytes, saveLink } from "../../attachments/file";
import { CHUNK_BYTES, toBase64, type AndroidFilesPlugin } from "../androidFiles";

function fakePlugin() {
  const chunks: string[] = [];
  const plugin: AndroidFilesPlugin = {
    start: vi.fn(async () => ({ id: "id-1" })),
    append: vi.fn(async ({ data }) => { chunks.push(data); }),
    finish: vi.fn(async ({ name }) => ({ name })),
    cancel: vi.fn(async () => undefined),
    fromUrl: vi.fn(async () => undefined),
  };
  return { plugin, chunks };
}

function setCapacitor(value: unknown) {
  (window as unknown as { Capacitor?: unknown }).Capacitor = value;
}

afterEach(() => {
  setCapacitor(undefined);
  vi.restoreAllMocks();
});

describe("сохранение файлов в приложении для Android", () => {
  it("кодирует в base64 как btoa", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 255, 128]);
    expect(toBase64(bytes)).toBe(btoa(String.fromCharCode(...bytes)));
  });

  it("отдаёт файл модулю кусками, которые склеиваются в целый base64", async () => {
    const { plugin, chunks } = fakePlugin();
    setCapacitor({ getPlatform: () => "android", Plugins: { QuazarFiles: plugin } });
    const bytes = new Uint8Array(CHUNK_BYTES * 2 + 5).map((_, i) => i % 251);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");

    await saveBytes(bytes, "Отчёт.docx");

    expect(chunks).toHaveLength(3);
    expect(chunks.join("")).toBe(toBase64(bytes));
    expect(plugin.finish).toHaveBeenCalledWith({ id: "id-1", name: "Отчёт.docx" });
    expect(click).not.toHaveBeenCalled();
  });

  it("при ошибке убирает недописанный файл", async () => {
    const { plugin } = fakePlugin();
    plugin.append = vi.fn(async () => { throw new Error("нет места"); });
    setCapacitor({ getPlatform: () => "android", Plugins: { QuazarFiles: plugin } });
    await expect(saveBytes(new Uint8Array([1, 2, 3]), "a.docx")).rejects.toThrow("нет места");
    expect(plugin.cancel).toHaveBeenCalledWith({ id: "id-1" });
  });

  it("в старом приложении без модуля просит обновиться, а не молчит", async () => {
    setCapacitor({ getPlatform: () => "android", Plugins: {} });
    const error = await saveBytes(new Uint8Array([1]), "a.docx").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveError);
    expect((error as Error).message).toBe(ANDROID_APP_TOO_OLD);
  });

  it("ссылку на час отдаёт системной загрузке полным адресом", async () => {
    const { plugin } = fakePlugin();
    setCapacitor({ getPlatform: () => "android", Plugins: { QuazarFiles: plugin } });
    await saveLink("/api/files/x?sig=1", "Запись.mp4");
    expect(plugin.fromUrl).toHaveBeenCalledWith({ url: new URL("/api/files/x?sig=1", window.location.href).href, name: "Запись.mp4" });
  });

  it("в браузере скачивает как раньше, по ссылке", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await saveBytes(new Uint8Array([1, 2]), "a.docx");
    expect(click).toHaveBeenCalledTimes(1);
  });
});
