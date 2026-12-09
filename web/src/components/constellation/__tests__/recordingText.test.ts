import { describe, expect, it } from "vitest";
import { canDeleteRecording, filesGoneText } from "../recordingText";

describe("удаление файлов записи встречи", () => {
  const rec = { status: "finished" as const, started_by: "bob" };

  it("удалить может включивший запись или модератор, и только готовую запись", () => {
    expect(canDeleteRecording(rec, "bob", "member")).toBe(true);
    expect(canDeleteRecording(rec, "alice", "member")).toBe(false);
    expect(canDeleteRecording(rec, "mod", "moderator")).toBe(true);
    expect(canDeleteRecording(rec, "owner", "owner")).toBe(true);
    expect(canDeleteRecording(rec, "bob", "visitor")).toBe(false);
    expect(canDeleteRecording(rec, null, "owner")).toBe(false);
    expect(canDeleteRecording({ ...rec, status: "expired" }, "bob", "member")).toBe(false);
    expect(canDeleteRecording({ ...rec, status: "recording" }, "bob", "member")).toBe(false);
  });

  it("подпись: удалили вручную — кто и когда, иначе — про 90 дней", () => {
    const nameOf = (id: string) => (id === "bob" ? "Боб" : "?");
    expect(filesGoneText({ files_deleted_by: null, files_deleted_at: null }, nameOf))
      .toBe("Файлы удалены: записи хранятся 90 дней");
    const at = new Date(2026, 11, 9, 15, 30).toISOString();
    expect(filesGoneText({ files_deleted_by: "bob", files_deleted_at: at }, nameOf))
      .toBe("Видео, звук и расшифровка удалены · Боб, 09.12");
    expect(filesGoneText({ files_deleted_by: null, files_deleted_at: at }, nameOf))
      .toBe("Видео, звук и расшифровка удалены · 09.12");
  });
});
