import { describe, expect, it } from "vitest";
import { droppedFiles, hasFileDrag, hasLocalFileReference } from "../fileDrop";

function transfer({ files = [], items = [], types = [], text = "", uri = "" }: {
  files?: File[];
  items?: { kind: string; getAsFile: () => File | null }[];
  types?: string[];
  text?: string;
  uri?: string;
} = {}): DataTransfer {
  return {
    files, items, types,
    getData: (type: string) => type === "text/plain" ? text : uri,
  } as unknown as DataTransfer;
}

describe("перетаскивание вложений", () => {
  it("принимает файл, даже когда список типов не содержит Files", () => {
    const file = new File(["text"], "note.txt");
    const data = transfer({ files: [file], types: ["text/plain"] });
    expect(hasFileDrag(data)).toBe(true);
    expect(droppedFiles(data)).toEqual([file]);
  });

  it("использует файл из элемента перетаскивания, если список файлов пуст", () => {
    const file = new File(["text"], "note.txt");
    const data = transfer({ items: [{ kind: "file", getAsFile: () => file }] });
    expect(hasFileDrag(data)).toBe(true);
    expect(droppedFiles(data)).toEqual([file]);
  });

  it.each([
    { text: "/Users/demo/Downloads/Отчёт.docx" },
    { text: "C:\\Users\\demo\\Отчёт.docx" },
    { uri: "# файл из Finder\r\nfile:///Volumes/Work/Report.docx" },
    { uri: "content://com.android.documents/report" },
  ])("распознаёт локальную ссылку без байтов файла", (payload) => {
    const data = transfer(payload);
    expect(hasLocalFileReference(data)).toBe(true);
    expect(droppedFiles(data)).toEqual([]);
  });

  it("пропускает обычный текст и веб-ссылку", () => {
    const data = transfer({ text: "Content: согласовать договор", uri: "https://example.test/Report.docx" });
    expect(hasLocalFileReference(data)).toBe(false);
  });
});
