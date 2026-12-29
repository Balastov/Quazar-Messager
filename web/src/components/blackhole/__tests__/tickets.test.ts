import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminTicketDetail } from "../../../api/admin";

const auth = vi.hoisted(() => ({ refreshSession: vi.fn(), user: null }));
vi.mock("../../../store/auth", () => ({ useAuthStore: Object.assign(
  (select: (state: typeof auth) => unknown) => select(auth), { getState: () => auth },
) }));
vi.mock("../../../api/admin", () => ({ adminApi: {
  tickets: vi.fn(), exportTickets: vi.fn(), ticket: vi.fn(), replyTicket: vi.fn(), editTicketReply: vi.fn(), setTicketStatus: vi.fn(),
  uploadTicketAttachment: vi.fn(), ticketAttachment: vi.fn(),
} }));
vi.mock("../../../ws/socket", () => ({ socket: { on: () => () => {} } }));
vi.mock("../../constellation/rules", () => ({ apiError: () => "Не удалось выполнить запрос" }));
const saveBytes = vi.hoisted(() => vi.fn());
vi.mock("../../../attachments/file", async (original) => ({ ...(await original<object>()), saveBytes }));
vi.mock("../../ChatImage", () => ({ default: () => null }));

const { adminApi } = await import("../../../api/admin");
const { default: Tickets } = await import("../Tickets");

let host: HTMLDivElement;
let root: Root;
const numbered = "Сделали:\n1. Первое\n2. Второе\n3. Третье";
const ticket = {
  id: "t1", number: 4, kind: "idea", text: "Тёмная тема", images: [], status: "in_progress",
  author: null, unread: 0, chat_id: "support-chat", created_at: "2026-12-20T10:00:00Z", updated_at: "2026-12-20T10:00:00Z",
  messages: [
    { id: "m1", sender: "bot", admin: null, payload: numbered, created_at: "2026-12-20T10:05:00Z", editable: true },
    { id: "m2", sender: "bot", admin: null, payload: "Взяли обращение №4 в работу.", created_at: "2026-12-20T10:06:00Z" },
  ],
} as unknown as AdminTicketDetail;

const button = (text: string) => {
  const found = [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`Нет кнопки «${text}»`);
  return found;
};

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(adminApi.tickets).mockResolvedValue([ticket]);
  vi.mocked(adminApi.ticket).mockResolvedValue(ticket);
  await act(async () => root.render(createElement(Tickets, { onChange: vi.fn() })));
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Тёмная тема"))!.click());
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("обращения в «Чёрной дыре»", () => {
  it("показывают нумерованный перечень с номерами", () => {
    const items = [...host.querySelectorAll("ol li")];
    expect(items.map((li) => li.textContent)).toEqual(["Первое", "Второе", "Третье"]);
    expect(items.map((li) => (li as HTMLLIElement).value)).toEqual([1, 2, 3]);
  });

  it("выгружаются в файл с тем же фильтром, что на экране", async () => {
    const bytes = new Uint8Array([80, 75]);
    vi.mocked(adminApi.exportTickets).mockResolvedValue(bytes);
    const period = host.querySelector<HTMLSelectElement>('[aria-label="Период"]')!;
    await act(async () => {
      period.value = "30";
      Simulate.change(period);
    });
    expect(adminApi.tickets).toHaveBeenLastCalledWith("open", undefined, 30);
    await act(async () => button("Выгрузить в Excel").click());
    expect(adminApi.exportTickets).toHaveBeenCalledWith("open", undefined, 30);
    expect(saveBytes).toHaveBeenCalledWith(bytes, expect.stringMatching(/^Обращения .+\.xlsx$/));
  });

  it("дают исправить только свой ответ", async () => {
    expect([...host.querySelectorAll("button")].filter((b) => b.textContent?.includes("Изменить"))).toHaveLength(1);
    vi.mocked(adminApi.editTicketReply).mockResolvedValue(ticket);
    await act(async () => button("Изменить").click());
    const box = host.querySelector<HTMLTextAreaElement>('[aria-label="Исправить ответ"]')!;
    expect(box.value).toBe(numbered);
    await act(async () => {
      box.value = "Сделали:\n1. Первое";
      Simulate.change(box);
    });
    await act(async () => button("Сохранить").click());
    expect(adminApi.editTicketReply).toHaveBeenCalledWith("t1", "m1", "Сделали:\n1. Первое");
  });

  it("предлагают статусы «Отклонено» и «Потеряло актуальность»", async () => {
    vi.mocked(adminApi.setTicketStatus).mockResolvedValue({ ...ticket, status: "rejected" });
    await act(async () => button("Отклонено").click());
    expect(adminApi.setTicketStatus).toHaveBeenCalledWith("t1", "rejected");
    expect(button("Потеряло актуальность")).toBeTruthy();
  });

  it("отправляют файл отдельным сообщением", async () => {
    vi.mocked(adminApi.uploadTicketAttachment).mockResolvedValue({ id: "00000000-0000-0000-0000-000000000001", size: 50 });
    vi.mocked(adminApi.replyTicket).mockResolvedValue(ticket);
    vi.mocked(adminApi.ticket).mockResolvedValue(ticket);
    const input = host.querySelector<HTMLInputElement>('[aria-label="Файлы к ответу"]')!;
    const file = new File(["%PDF-1.4"], "отчёт.pdf", { type: "application/pdf" });
    Object.defineProperty(input, "files", { value: [file] });
    await act(async () => Simulate.change(input));
    expect(host.textContent).toContain("отчёт.pdf");
    await act(async () => button("Ответить").click());
    expect(adminApi.uploadTicketAttachment).toHaveBeenCalledTimes(1);
    const [, payload, ids] = vi.mocked(adminApi.replyTicket).mock.calls[0];
    expect(payload.startsWith("FILE1:")).toBe(true);
    expect(JSON.parse(payload.slice(6)).name).toBe("отчёт.pdf");
    expect(ids).toEqual(["00000000-0000-0000-0000-000000000001"]);
  });
});
