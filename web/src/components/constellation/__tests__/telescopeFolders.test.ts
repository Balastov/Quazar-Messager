import { describe, expect, it } from "vitest";
import { buildTelescopeFolders, folderOptions, onlyLinkedFolders } from "../telescopeFolders";

describe("папки Телескопа", () => {
  it("собирает вложенные проекты, сохраняя чаты без папки", () => {
    const { roots, rootChats } = buildTelescopeFolders([
      { id: "project", name: "Проект" },
      { id: "stage", name: "Этап", parent_id: "project" },
      { id: "empty", name: "Пустая папка" },
    ], [
      { id: "linked", title: "Смета", linked: true, folder_id: "stage" },
      { id: "root", title: "Общий чат", linked: true },
      { id: "missing", title: "Старая папка", linked: true, folder_id: "deleted" },
    ]);
    expect(rootChats.map((chat) => chat.id)).toEqual(["root", "missing"]);
    expect(onlyLinkedFolders(roots).map((node) => node.folder.id)).toEqual(["project"]);
    expect(roots[0].children[0].chats[0].id).toBe("linked");
    expect(folderOptions(roots).map(({ folder, level }) => [folder.id, level]))
      .toEqual([["project", 0], ["stage", 1], ["empty", 0]]);
  });

  it("показывает пустую папку, созданную в Телескопе", () => {
    const { roots } = buildTelescopeFolders([
      { id: "mine", name: "Своя", linked: true },
      { id: "owui", name: "Из OWUI" },
    ], []);
    expect(onlyLinkedFolders(roots).map((node) => node.folder.id)).toEqual(["mine"]);
  });

  it("выводит папки с повреждённой связью на верхний уровень", () => {
    const { roots } = buildTelescopeFolders([
      { id: "one", name: "Один", parent_id: "two" },
      { id: "two", name: "Два", parent_id: "one" },
      { id: "three", name: "Три", parent_id: "unknown" },
    ], []);
    expect(folderOptions(roots).map(({ level }) => level)).toEqual([0, 0, 0]);
  });
});
