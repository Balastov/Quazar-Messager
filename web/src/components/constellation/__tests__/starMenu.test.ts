import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StarDetail, VoicePresence } from "../../../api/stars";

const memory = new Map<string, string>();
const storage = { getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, value: string) => void memory.set(k, value), removeItem: (k: string) => void memory.delete(k) };
vi.stubGlobal("localStorage", storage);
vi.stubGlobal("sessionStorage", storage);
vi.mock("../../../ws/socket", () => ({ socket: { on: () => () => {}, onStatus: () => () => {}, send: vi.fn(), isOpen: () => true } }));

const { default: ChannelSidebar } = await import("../ChannelSidebar");

const person = (user_id: string, extra: Partial<VoicePresence> = {}) =>
  ({ user_id, joined_at: "2026-12-27T10:00:00Z", server_muted: false, ...extra }) as VoicePresence;
const names = ["Игорь Петров", "Мария Соколова", "Ольга Ким", "Пётр Орлов"];
const detail = (voice: Record<string, VoicePresence[]>) => ({
  id: "star", name: "Офис", kind: "work", my_role: "member", my_permissions: [], member_count: 4,
  channels: [
    { id: "main", kind: "satellite", name: "главный", position: 0 },
    { id: "room", kind: "planet", name: "Переговорная", position: 0, capacity: 10, access: "open", floor_id: "f1" },
    { id: "cab", kind: "planet", name: "Кабинет", position: 1, capacity: 10, access: "personal", floor_id: "f2" },
  ],
  floors: [{ id: "f1", name: "1 этаж", position: 0, version: 1 }, { id: "f2", name: "2 этаж", position: 1, version: 1 }],
  members: names.map((display_name, i) => ({ user: { id: `u${i}`, username: `u${i}`, display_name }, role: "member" })),
  voice,
}) as unknown as StarDetail;

let host: HTMLDivElement;
let root: Root;
function show(voice: Record<string, VoicePresence[]>, activeChannelId: string | null = null) {
  act(() => root.render(createElement(ChannelSidebar, {
    detail: detail(voice), activeChannelId, onOpenFiles: () => {}, onOpenChannel: () => {}, onAddChannel: () => {},
    onEditChannel: () => {}, onOpenSettings: () => {}, onToggleMembers: () => {}, membersOpen: false,
  })));
}
const row = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("левое меню Звезды", () => {
  it("в строке Комнаты видно, кто внутри, а пустая подписана «Никого»", () => {
    show({ room: [person("u0", { hand: true }), person("u1")] });
    expect(row("Переговорная").textContent).toContain("Игорь, Мария");
    // Поднятая рука — только в раскрытом списке, в строке её нет.
    expect(host.querySelector('[aria-label="Рука поднята"]')).toBeNull();
    expect(row("Кабинет").textContent).toContain("Никого");
    expect(row("Кабинет").querySelector('[aria-label="личный кабинет"]')).not.toBeNull();
    expect(host.textContent).toContain("Звезда · 4 участника");
    expect(host.textContent).toContain("свободно");
  });

  it("лиц не больше трёх: остальные числом", () => {
    show({ room: [0, 1, 2, 3].map((i) => person(`u${i}`)) });
    expect(row("Переговорная").textContent).toContain("+2");
  });

  it("открытая Комната раскрыта: полные имена, поднятая рука и выключенные микрофоны", () => {
    show({ room: [person("u0", { hand: true }), person("u1", { mic_off: true })] }, "room");
    expect(row("Переговорная").textContent).toContain("2 из 10");
    expect(host.textContent).toContain("Мария Соколова");
    expect(host.querySelector('[aria-label="Рука поднята"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Микрофон выключен"]')).not.toBeNull();
  });
});
