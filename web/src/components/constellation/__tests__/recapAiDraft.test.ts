import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RecapAiDraft from "../RecapAiDraft";
import { meetingRecapsApi, type AiRecapDraft, type MeetingRecapDraft } from "../../../api/meetingRecaps";

vi.mock("../../../api/meetingRecaps", () => ({ meetingRecapsApi: { aiDraft: vi.fn(), requestAiDraft: vi.fn() } }));

const draft: MeetingRecapDraft = {
  title: "Релиз", decisions: "• Выходим в пятницу",
  actions: [{ id: "a1", title: "Проверить сборку", assignee_id: "bob", due_on: "2026-12-09", task_id: null }],
};
const idle: AiRecapDraft = { enabled: true, available: true, status: "idle", source: null, draft: null, error: null };
let host: HTMLDivElement, root: Root;
const onApply = vi.fn();

beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function render(props: { autoApply?: boolean; replaceWarning?: string | null } = {}) {
  await act(async () => root.render(createElement(RecapAiDraft, {
    starId: "star", recordingId: "rec", autoApply: props.autoApply ?? true,
    replaceWarning: props.replaceWarning ?? null, disabled: false, onApply,
  })));
}
async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent === label);
  expect(button, label).toBeDefined(); await act(async () => button!.click());
}

it("fills empty recap with the ready draft once and says it must be checked", async () => {
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValue({ ...idle, status: "ready", source: "speakers", draft });
  await render();
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(onApply).toHaveBeenCalledWith(draft);
  expect(host.textContent).toContain("по расшифровке по участникам");
  expect(host.textContent).toContain("Проверьте решения, исполнителей и сроки");
  await render();
  expect(onApply).toHaveBeenCalledTimes(1);
});

it("waits while the draft is being prepared, then applies it", async () => {
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValueOnce({ ...idle, status: "running", source: "mixed" });
  await render();
  expect(host.textContent).toContain("ИИ готовит черновик итогов по общей расшифровке");
  expect(onApply).not.toHaveBeenCalled();
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValue({ ...idle, status: "ready", source: "mixed", draft });
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(onApply).toHaveBeenCalledWith(draft);
});

it("never replaces saved recap silently: offers a button with a confirmation", async () => {
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValue({ ...idle, status: "ready", source: "mixed", draft });
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  await render({ autoApply: false, replaceWarning: "Текущие тема, решения и поручения будут заменены." });
  expect(onApply).not.toHaveBeenCalled();
  await click("Подставить черновик ИИ");
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("будут заменены"));
  expect(onApply).not.toHaveBeenCalled();
  await click("Подставить черновик ИИ");
  expect(onApply).toHaveBeenCalledWith(draft);
});

it("asks for consent before sending the transcript to Cloudflare", async () => {
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValue({ ...idle });
  vi.mocked(meetingRecapsApi.requestAiDraft).mockResolvedValue({ ...idle, status: "queued", source: "mixed" });
  await render();
  await click("Черновик от ИИ");
  expect(host.textContent).toContain("Cloudflare");
  expect(host.textContent).toContain("ничего не публикует");
  await click("Отмена");
  expect(meetingRecapsApi.requestAiDraft).not.toHaveBeenCalled();
  await click("Черновик от ИИ");
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValue({ ...idle, status: "queued", source: "mixed" });
  await click("Отправить и подготовить");
  expect(meetingRecapsApi.requestAiDraft).toHaveBeenCalledWith("star", "rec");
  expect(host.textContent).toContain("ИИ готовит черновик");
});

it("keeps the previous draft after a failed retry and never auto-applies a failed one", async () => {
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValue({ ...idle, status: "failed", source: "mixed", draft,
    error: "ИИ не смог подготовить черновик. Попробуйте позже" });
  await render();
  expect(onApply).not.toHaveBeenCalled();
  expect(host.textContent).toContain("ИИ не смог подготовить черновик");
  expect(host.textContent).toContain("Остался прежний черновик от ИИ.");
  await click("Подставить черновик ИИ");
  expect(onApply).toHaveBeenCalledWith(draft);
  expect(host.textContent).toContain("Подготовить черновик заново");
});

it("explains what to do without a transcript and hides itself when not configured", async () => {
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValue({ ...idle, available: false });
  await render();
  expect(host.textContent).toContain("Расшифруйте запись");
  expect(host.querySelector("button")).toBeNull();
  vi.mocked(meetingRecapsApi.aiDraft).mockResolvedValue({ ...idle, enabled: false });
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  expect(host.textContent).toBe("");
});
