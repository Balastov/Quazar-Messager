import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { starsApi, type StarDetail, type StarRecording } from "../../../api/stars";
import RecordingEditDialog from "../RecordingEditDialog";
import { canEditRecording } from "../recordingText";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
afterEach(() => vi.restoreAllMocks());

const recording: StarRecording = {
  id: "recording", status: "finished", started_by: "alice", started_at: "2026-12-12T10:00:00Z",
  ended_at: "2026-12-12T11:00:00Z", title: "Планёрка", metadata_version: 2,
  participants: [{ id: "participant", user_id: "alice", name: "Алиса" },
    { id: "guest", user_id: null, name: "Гость из комнаты" }],
};
const detail = { id: "star", members: [
  { user: { id: "alice", username: "alice", display_name: "Алиса" }, role: "member" },
  { user: { id: "bob", username: "bob", display_name: "Боб" }, role: "member" },
] } as StarDetail;

it("редактирует название, удаляет автоматического участника и добавляет участника Звезды и гостя", async () => {
  const save = vi.spyOn(starsApi, "updateRecordingMetadata").mockResolvedValue({ ...recording, metadata_version: 3 });
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(RecordingEditDialog, { detail, recording, onSaved, onClose })));
    const dialog = document.querySelector('[role="dialog"]')!;
    const inputs = dialog.querySelectorAll("input");
    await act(async () => {
      inputs[0].value = "  Обсуждение проекта  ";
      Simulate.change(inputs[0]);
    });
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Удалить участника Алиса"]')!.click());
    const select = dialog.querySelector("select")!;
    await act(async () => { select.value = "bob"; Simulate.change(select); });
    await act(async () => { inputs[1].value = "  Внешний эксперт  "; Simulate.change(inputs[1]); });
    await act(async () => Simulate.keyDown(inputs[1], { key: "Enter" }));
    await act(async () => Simulate.submit(dialog.querySelector("form")!));
    expect(save).toHaveBeenCalledWith("star", "recording", {
      version: 2, title: "Обсуждение проекта", participants: [
        { id: "guest", user_id: null, name: "Гость из комнаты" },
        { user_id: "bob", name: "Боб" }, { user_id: null, name: "Внешний эксперт" },
      ],
    });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ metadata_version: 3 }));
    expect(onClose).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});

it("при конфликте версий сохраняет введённые данные и не повторяет устаревший запрос", async () => {
  const save = vi.spyOn(starsApi, "updateRecordingMetadata").mockRejectedValue({ isAxiosError: true, response: { status: 409 } });
  const host = document.createElement("div");
  const root = createRoot(host);
  const onClose = vi.fn();
  try {
    await act(async () => root.render(createElement(RecordingEditDialog, { detail, recording, onSaved: vi.fn(), onClose })));
    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () => Simulate.submit(dialog.querySelector("form")!));
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("Запись уже изменена");
    expect(dialog.querySelector<HTMLInputElement>("input")!.value).toBe("Планёрка");
    expect(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    await act(async () => Simulate.submit(dialog.querySelector("form")!));
    expect(save).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it("редактирование доступно автору и модераторам даже после удаления файлов", () => {
  expect(canEditRecording(recording, "alice", "member")).toBe(true);
  expect(canEditRecording({ ...recording, status: "expired" }, "mod", "moderator")).toBe(true);
  expect(canEditRecording(recording, "bob", "member")).toBe(false);
  expect(canEditRecording(recording, "alice", "visitor")).toBe(false);
  expect(canEditRecording({ ...recording, status: "recording" }, "alice", "owner")).toBe(false);
});
