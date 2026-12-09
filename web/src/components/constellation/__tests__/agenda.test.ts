import { describe, expect, it } from "vitest";
import type { MyStarRole, StarBooking, StarDetail } from "../../../api/stars";
import { applyFormat, continueList } from "../../../chat/format";
import { parseBlocks, type Block, type ListItem } from "../../../chat/markdown";
import { agendaRights, meetingInRoom, meetingNow, setTaskLine, taskCount } from "../agenda";

const MIN = 60_000;
const T0 = Date.parse("2026-12-09T10:00:00Z");

const booking = (patch: Partial<StarBooking> = {}): StarBooking => ({
  id: "b1",
  channel_id: "room",
  title: "Планёрка",
  starts_at: new Date(T0).toISOString(),
  ends_at: new Date(T0 + 60 * MIN).toISOString(),
  created_by: "author",
  attendees: [],
  agenda: "",
  agenda_version: 0,
  ...patch,
});

const star = (role: MyStarRole, inside: { id: string; host?: boolean }[] = []) =>
  ({
    my_role: role,
    voice: { room: inside.map((p) => ({ user_id: p.id, joined_at: "", server_muted: false, is_host: !!p.host })) },
  }) as unknown as StarDetail;

const tasks = (blocks: Block[]): NonNullable<ListItem["task"]>[] =>
  blocks.flatMap((b) =>
    b.t === "list" ? b.items.flatMap((i) => (i.task ? [i.task] : [])) : b.t === "quote" ? tasks(b.children) : []
  );

describe("agenda checklists", () => {
  it("parses «- [ ]» items with their source lines, also inside quotes", () => {
    const text = "Темы\n\n- [ ] Бюджет\n- [x] Итоги\n- просто пункт\n\n> 1. [X] В цитате";
    expect(tasks(parseBlocks(text, { tasks: true }))).toEqual([
      { checked: false, line: 2, source: "Бюджет" },
      { checked: true, line: 3, source: "Итоги" },
      { checked: true, line: 6, source: "В цитате" },
    ]);
    // Без tasks (обычные сообщения) — как раньше, просто текст пункта.
    expect(tasks(parseBlocks(text))).toEqual([]);
  });

  it("ticks a line locally the same way the server does", () => {
    const text = "- [ ] Бюджет\n> 2. [x] Итоги";
    expect(setTaskLine(text, 0, true)).toBe("- [x] Бюджет\n> 2. [x] Итоги");
    expect(setTaskLine(text, 1, false)).toBe("- [ ] Бюджет\n> 2. [ ] Итоги");
    expect(setTaskLine(text, 5, true)).toBe(text);
    expect(taskCount("- [x] a\n- [ ] b\n- c\n1. [X] d")).toEqual({ done: 2, total: 3 });
  });

  it("adds checklist items from the format bar and continues them on Enter", () => {
    expect(applyFormat("Бюджет\nИтоги", 0, 12, "checklist").value).toBe("- [ ] Бюджет\n- [ ] Итоги");
    // Повторное нажатие снимает чек-лист, а обычный список не принимает его за свой.
    expect(applyFormat("- [ ] Бюджет", 0, 12, "checklist").value).toBe("Бюджет");
    expect(applyFormat("- [ ] Бюджет", 0, 12, "bullet").value).not.toBe("Бюджет");
    const value = "- [x] Бюджет";
    expect(continueList(value, value.length, value.length)?.value).toBe("- [x] Бюджет\n- [ ] ");
    // Пустой пункт по Enter — выход из списка.
    expect(continueList("- [ ] ", 6, 6)?.value).toBe("");
  });
});

describe("agenda rights", () => {
  const during = T0 + 5 * MIN;
  const before = T0 - 60 * MIN;

  it("counts the meeting from 15 minutes before to 30 after", () => {
    const b = booking();
    expect(meetingNow(b, T0 - 15 * MIN)).toBe(true);
    expect(meetingNow(b, T0 - 16 * MIN)).toBe(false);
    expect(meetingNow(b, T0 + 90 * MIN)).toBe(true);
    expect(meetingNow(b, T0 + 91 * MIN)).toBe(false);
  });

  it("lets the author and staff edit any time, the host only during the meeting", () => {
    const b = booking();
    expect(agendaRights(star("member"), b, "author", before)).toEqual({ edit: true, check: true });
    expect(agendaRights(star("moderator"), b, "me", before).edit).toBe(true);
    expect(agendaRights(star("member", [{ id: "me", host: true }]), b, "me", before).edit).toBe(false);
    expect(agendaRights(star("member", [{ id: "me", host: true }]), b, "me", during)).toEqual({ edit: true, check: true });
  });

  it("lets people in the room tick items during the meeting, but not edit", () => {
    const b = booking();
    const inside = star("member", [{ id: "ann", host: true }, { id: "me" }]);
    expect(agendaRights(inside, b, "me", during)).toEqual({ edit: false, check: true });
    expect(agendaRights(inside, b, "me", before)).toEqual({ edit: false, check: false });
    expect(agendaRights(star("member"), b, "me", during)).toEqual({ edit: false, check: false });
    expect(agendaRights(star("visitor", [{ id: "me" }]), b, "me", during)).toEqual({ edit: false, check: false });
  });

  it("shows the room's running meeting, else the one about to start", () => {
    const now = booking({ id: "now" });
    const next = booking({
      id: "next",
      starts_at: new Date(T0 + 60 * MIN).toISOString(),
      ends_at: new Date(T0 + 120 * MIN).toISOString(),
    });
    const elsewhere = booking({ id: "other", channel_id: "hall" });
    expect(meetingInRoom([next, now, elsewhere], "room", during)?.id).toBe("now");
    expect(meetingInRoom([next, now], "room", T0 + 50 * MIN)?.id).toBe("now");
    // Встреча кончилась, следующая уже идёт.
    expect(meetingInRoom([next, now], "room", T0 + 65 * MIN)?.id).toBe("next");
    expect(meetingInRoom([now], "room", T0 + 3 * 60 * MIN)).toBeNull();
  });
});
