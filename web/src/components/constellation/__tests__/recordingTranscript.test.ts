import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RecordingTranscript from "../RecordingTranscript";
import { starsApi } from "../../../api/stars";

vi.mock("../../../api/stars", () => ({ starsApi: { recordingTranscript: vi.fn() } }));
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
async function render() { await act(async () => root.render(createElement(RecordingTranscript, { starId: "star", recordingId: "rec" }))); }
const buttons = () => [...host.querySelectorAll("button")].map((button) => button.textContent);

it("shows nothing for a recording without an old transcript", async () => {
  vi.mocked(starsApi.recordingTranscript).mockResolvedValue({ status: "idle", text: "" });
  await render();
  expect(host.textContent).toBe("");
});
it("keeps an old transcript readable but offers no way to start a new one", async () => {
  vi.mocked(starsApi.recordingTranscript).mockResolvedValue({ status: "ready", text: "Обсудили план" });
  await render();
  expect(buttons()).toEqual(["Показать расшифровку", "⬇ Текст .txt"]);
  await act(async () => host.querySelector("button")!.click());
  expect(host.textContent).toContain("Обсудили план");
});
it("loads after a network failure and marks a partial text", async () => {
  vi.mocked(starsApi.recordingTranscript).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ status: "failed", text: "Первая половина" });
  await render(); expect(host.textContent).toBe("");
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(host.textContent).toContain("только часть встречи");
});
