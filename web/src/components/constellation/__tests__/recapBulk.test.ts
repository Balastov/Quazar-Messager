import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecapAction } from "../../../api/meetingRecaps";
import type { StarDetail } from "../../../api/stars";
import RecapBulkBar from "../RecapBulkBar";
import { applyBulk, defaultDue, endOfMonth, missingAssignees, nextFriday, plusDays, withDefaultDue } from "../recapBulk";

const action = (id: string, fields: Partial<RecapAction> = {}): RecapAction =>
  ({ id, title: `Поручение ${id}`, assignee_id: null, due_on: null, task_id: null, ...fields });

describe("даты", () => {
  const thu = new Date(2026, 11, 17, 22, 30); // четверг, поздний вечер
  it("срок по умолчанию — сегодня +14 дней по местной дате", () => {
    expect(defaultDue(thu)).toBe("2026-12-31");
    expect(plusDays(14, new Date(2026, 11, 25))).toBe("2027-01-08");
  });
  it("пятница — ближайшая после сегодня, в пятницу — следующая", () => {
    expect(nextFriday(thu)).toBe("2026-12-18");
    expect(nextFriday(new Date(2026, 11, 18))).toBe("2026-12-25");
    expect(nextFriday(new Date(2026, 11, 19))).toBe("2026-12-25");
  });
  it("конец месяца", () => {
    expect(endOfMonth(thu)).toBe("2026-12-31");
    expect(endOfMonth(new Date(2028, 1, 3))).toBe("2028-02-29");
  });
});

describe("массовая правка", () => {
  const actions = [
    action("a"),
    action("b", { assignee_id: "petrova", due_on: "2026-12-20" }),
    action("c", { assignee_id: "petrova", task_id: "t1" }),
  ];
  it("только пустые поля: заполненное и поручения с задачами не трогает", () => {
    const next = applyBulk(actions, new Set(), { assignee_id: "ivanov", due_on: "2026-12-31", onlyEmpty: true });
    expect(next[0]).toMatchObject({ assignee_id: "ivanov", due_on: "2026-12-31" });
    expect(next[1]).toMatchObject({ assignee_id: "petrova", due_on: "2026-12-20" });
    expect(next[2]).toBe(actions[2]);
  });
  it("заменить у выбранных: меняет только отмеченные", () => {
    const next = applyBulk(actions, new Set(["b"]), { assignee_id: null, due_on: undefined, onlyEmpty: false });
    expect(next[0]).toBe(actions[0]);
    expect(next[1]).toMatchObject({ assignee_id: null, due_on: "2026-12-20" });
  });
  it("пустой срок черновика получает +14, заданный остаётся", () => {
    const now = new Date(2026, 11, 17);
    expect(withDefaultDue([action("a"), action("b", { due_on: "2026-12-20" })], now).map((item) => item.due_on))
      .toEqual(["2026-12-31", "2026-12-20"]);
  });
});

describe("публикация без исполнителей", () => {
  it("мешают только поручения без исполнителя и без задачи", () => {
    expect(missingAssignees([
      action("a"), action("b", { assignee_id: "ivanov" }), action("c", { task_id: "t" }),
    ])).toEqual(["a"]);
    expect(missingAssignees([])).toEqual([]);
  });
});

describe("панель", () => {
  let host: HTMLDivElement, root: Root;
  const members = [
    { user: { id: "ivanov", display_name: "Иванов" } },
    { user: { id: "petrova", display_name: "Петрова" } },
  ] as unknown as StarDetail["members"];
  const onApply = vi.fn(), onCreateTasks = vi.fn(), onSelectAll = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks(); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 17, 12));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  const render = (actions: RecapAction[], selected: string[] = []) => act(async () => root.render(createElement(RecapBulkBar, {
    actions, members, nameOf: (user) => (user as { display_name: string }).display_name, selected: new Set(selected),
    busy: false, canCreate: true, onSelectAll, onApply, onCreateTasks,
  })));
  const button = (text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text))!;
  const choose = async (label: string, value: string) => {
    const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    await act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
  };

  it("без выбора: ко всем пустым, срок уже +14", async () => {
    await render([action("a"), action("b", { due_on: "2026-12-20" }), action("c", { task_id: "t" })]);
    expect(host.textContent).toContain("применятся ко всем поручениям");
    expect(host.querySelector<HTMLInputElement>('input[type="date"]')!.value).toBe("2026-12-31");
    expect(host.textContent).toContain("Поручения с созданными задачами не меняются");
    await choose("Исполнитель для выбранных поручений", "ivanov");
    expect(button("Применить").textContent).toBe("Применить (2)");
    await act(async () => button("Применить").click());
    const [next] = onApply.mock.calls[0] as [RecapAction[]];
    expect(next.map((item) => [item.assignee_id, item.due_on])).toEqual([
      ["ivanov", "2026-12-31"], ["ivanov", "2026-12-20"], [null, null],
    ]);
    await act(async () => button("Создать задачи").click());
    expect(onCreateTasks).toHaveBeenCalledWith(["a", "b"]);
  });

  it("с выбором: только отмеченные, «Выбрать все» без поручений с задачами", async () => {
    await render([action("a"), action("b"), action("c", { task_id: "t" })], ["b"]);
    expect(host.textContent).toContain("Выбрано: 1");
    expect(button("Создать задачи").textContent).toBe("Создать задачи (1)");
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(onSelectAll).toHaveBeenCalledWith(["a", "b"]);
  });
});
