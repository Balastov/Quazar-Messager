import { expect, it } from "vitest";
import type { GuideState, QueueEntry } from "../../../api/guide";
import { newcomers } from "../../../store/guide";
import { splitNames } from "../guide/AddPupilDialog";
import { offSchedule, queueText, roomPlan, sameName, when } from "../guide/text";

const entry = (more: Partial<QueueEntry> = {}): QueueEntry => ({
  id: "q", name: "Соня", channel_id: "r", known: true, reason: "schedule", since: "", starts_at: "2026-12-31T11:00:00Z", ...more,
});
const now = Date.parse("2026-12-31T10:50:00Z");

it("жёлтым — все, кто не по графику или незнаком", () => {
  expect(offSchedule(entry())).toBe(false);
  expect(offSchedule(entry({ reason: "again" }))).toBe(true);
  expect(offSchedule(entry({ known: false }))).toBe(true);
});

it("говорит, почему человек в Очереди", () => {
  expect(queueText(entry(), now)).toBe("по графику, в 14:00");
  expect(queueText(entry({ reason: "returning" }), now)).toContain("вернулся");
  expect(queueText(entry({ known: false, channel_id: null }), now)).toContain("скажите, кто это");
});

it("время встречи — московское", () => {
  expect(when("2026-12-31T11:00:00Z", new Date(now))).toBe("сегодня 14:00");
  expect(when("2026-12-31T21:30:00Z", new Date(now))).toBe("завтра 0:30");
  expect(roomPlan(undefined, now)).toBe("Без расписания");
});

it("переспрашивает, если человек назвался не так, как записан", () => {
  expect(sameName("Соня", " соня ")).toBe(true);
  expect(sameName("Соня Петрова", "Соня")).toBe(true);
  expect(sameName("Соня Петрова", "Соня Иванова")).toBe(false);
  expect(sameName("Петя", "Маша")).toBe(false);
});

it("семья через запятую: пробелы и повторы убираем", () => {
  expect(splitNames(" Соня ,  Ирина  Петрова,, Соня")).toEqual(["Соня", "Ирина Петрова"]);
});

it("стучит только о новых и молчит при первой загрузке", () => {
  const state = (...ids: string[]): GuideState => ({ code: "c", rooms: [], next_id: null, queue: ids.map((id) => entry({ id })) });
  expect(newcomers(undefined, state("a"))).toEqual([]);
  expect(newcomers(state("a"), state("a", "b")).map((q) => q.id)).toEqual(["b"]);
});
