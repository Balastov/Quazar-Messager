import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AdminBoardSound } from "../../../api/admin";

vi.mock("../../../api/admin", () => ({
  adminApi: {
    boardSounds: vi.fn(), addBoardSound: vi.fn(), editBoardSound: vi.fn(),
    replaceBoardSoundFile: vi.fn(), resetBoardSoundFile: vi.fn(), deleteBoardSound: vi.fn(),
  },
}));
const { adminApi } = await import("../../../api/admin");
const { default: BoardSounds } = await import("../BoardSounds");

const sound = (patch: Partial<AdminBoardSound> = {}): AdminBoardSound => ({
  id: "rimshot", name: "Ба-дум-тсс", emoji: "🥁", description: "После шутки", url: "/sounds/board/rimshot.wav",
  can_reset: false, ...patch,
});
let host: HTMLDivElement, root: Root;
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === label)!;
const input = (label: string, scope: ParentNode = host) => scope.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const type = (node: HTMLInputElement, value: string) => act(async () => Simulate.change(node, { target: { value } } as never));
const flush = async () => { for (let i = 0; i < 3; i++) await act(async () => {}); };

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.mocked(adminApi.boardSounds).mockResolvedValue([sound(), sound({ id: "gong", name: "Гонг", emoji: "🔔", description: "" })]);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(createElement(BoardSounds)));
  await flush();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("lists the sounds with icon, label and description", () => {
  expect(host.textContent).toContain("Звуки созвона · 2");
  expect(host.textContent).toContain("🥁Ба-дум-тссПосле шутки");
  expect(host.textContent).toContain("Без описания");
});

it("edits icon, label and description of a sound", async () => {
  vi.mocked(adminApi.editBoardSound).mockImplementation(async (id, fields) => sound({ id, ...fields }));
  await act(async () => button("Изменить").click());
  const row = host.querySelector("ol form")!;
  await type(input("Значок", row), "🪘");
  await type(input("Подпись на кнопке", row), "Барабаны");
  await type(input("Описание", row), "Для торжественных моментов");
  await act(async () => button("Сохранить").click());
  await flush();
  expect(adminApi.editBoardSound).toHaveBeenCalledWith("rimshot", { name: "Барабаны", emoji: "🪘", description: "Для торжественных моментов" });
  expect(host.textContent).toContain("🪘БарабаныДля торжественных моментов");
});

it("offers the standard file back after a replacement and asks before deleting", async () => {
  vi.mocked(adminApi.boardSounds).mockResolvedValue([sound({ can_reset: true, url: "/media/stars/board/x.ogg" })]);
  await act(async () => root.render(createElement("div")));
  await act(async () => root.render(createElement(BoardSounds)));
  await flush();
  vi.mocked(adminApi.resetBoardSoundFile).mockResolvedValue(sound());
  await act(async () => button("Вернуть стандартный").click());
  await flush();
  expect(adminApi.resetBoardSoundFile).toHaveBeenCalledWith("rimshot");
  expect(button("Вернуть стандартный")).toBeUndefined();

  vi.mocked(adminApi.deleteBoardSound).mockResolvedValue(undefined as never);
  await act(async () => button("Удалить").click());
  expect(adminApi.deleteBoardSound).not.toHaveBeenCalled();
  await act(async () => button("Да, удалить").click());
  await flush();
  expect(adminApi.deleteBoardSound).toHaveBeenCalledWith("rimshot");
  expect(host.textContent).toContain("Звуков нет");
});

it("adds a sound only with a label, an icon and a file", async () => {
  const add = button("Добавить");
  const form = host.querySelector<HTMLFormElement>('form[aria-label="Новый звук"]')!;
  await type(input("Подпись на кнопке", form), "Кря");
  expect(add.disabled).toBe(true);
  const file = new File([new Uint8Array([1, 2, 3])], "duck.wav", { type: "audio/wav" });
  vi.mocked(adminApi.addBoardSound).mockResolvedValue(sound({ id: "duck", name: "Кря", emoji: "🔊", description: "" }));
  await act(async () => Simulate.change(input("Файл звука"), { target: { files: [file] } } as never));
  expect(add.disabled).toBe(false);
  await act(async () => add.click());
  await flush();
  expect(adminApi.addBoardSound).toHaveBeenCalledWith({ name: "Кря", emoji: "🔊", description: "" }, file);
  expect(host.textContent).toContain("Звуки созвона · 3");
});
