import { describe, expect, it } from "vitest";
import type { StarBooking } from "../../../api/stars";
import {
  addDays, addMonths, clock, duration, endInstant, freeSpans, monthOf, mskDay, mskInstant, mskMinutes, mskWall, openFrom, pickSpan, slotsOf, weekOf, weekTitle,
} from "../calendar";

const msk = (text: string) => Date.parse(`${text}:00+03:00`);
const NOW = msk("2026-12-23T13:20");
const DAY = "2026-12-23";
const booking = (id: string, from: string, to: string) =>
  ({ id, starts_at: new Date(msk(from)).toISOString(), ends_at: new Date(msk(to)).toISOString() }) as StarBooking;

describe("московское время", () => {
  it("день и минуты — по Москве, а не по часам компьютера", () => {
    expect(mskDay("2026-12-22T21:30:00Z")).toBe("2026-12-23");
    expect(mskMinutes("2026-12-22T21:30:00Z")).toBe(30);
    expect(mskInstant(DAY, 90).toISOString()).toBe("2026-12-22T22:30:00.000Z");
    expect(mskWall("2026-12-22T21:30:00Z").getDate()).toBe(23);
    expect(mskWall("2026-12-22T21:30:00Z").getHours()).toBe(0);
  });
  it("бронь до полуночи остаётся в своём дне", () => {
    expect(endInstant(DAY, 1440).getTime()).toBe(msk("2026-12-23T23:59"));
  });
});

describe("дни", () => {
  it("неделя с понедельника, в том числе из воскресенья и через Новый год", () => {
    expect(weekOf("2026-12-27")[0]).toBe("2026-12-21");
    expect(weekOf("2027-01-01")).toEqual(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
    expect(weekTitle(weekOf(DAY))).toBe("21–27 декабря");
  });
  it("месяц — целыми неделями; 31-е не перескакивает через месяц", () => {
    const days = monthOf("2026-12-10");
    expect([days[0], days[days.length - 1], days.length]).toEqual(["2026-11-30", "2027-01-03", 35]);
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("подписи", () => {
    expect([clock(545), clock(1440), duration(90), duration(120), duration(45)]).toEqual(["9:05", "24:00", "1 ч 30 мин", "2 ч", "45 мин"]);
  });
});

describe("свободное время", () => {
  const slots = slotsOf([booking("b", "2026-12-23T15:00", "2026-12-23T16:30"), booking("a", "2026-12-23T13:00", "2026-12-23T14:00")], DAY);

  it("встреча через полночь видна в обоих днях своей частью", () => {
    const night = [booking("n", "2026-12-23T23:00", "2026-12-24T01:00")];
    expect(slotsOf(night, DAY)[0]).toMatchObject({ from: 1380, to: 1440 });
    expect(slotsOf(night, "2026-12-24")[0]).toMatchObject({ from: 0, to: 60 });
    expect(slotsOf(night, "2026-12-25")).toEqual([]);
  });
  it("сегодня — только с этой минуты, в прошлом и дальше 60 дней — ничего", () => {
    expect(openFrom(DAY, NOW)).toBe(13 * 60 + 30);
    expect(freeSpans(slots, DAY, NOW)).toEqual([{ from: 840, to: 900 }, { from: 990, to: 1200 }]);
    expect(freeSpans([], "2026-12-22", NOW)).toEqual([]);
    expect(freeSpans([], addDays(DAY, 60), NOW)).toEqual([{ from: 480, to: 1200 }]);
    expect(freeSpans([], addDays(DAY, 61), NOW)).toEqual([]);
  });
  it("нажатие — час, но не поверх следующей встречи", () => {
    expect(pickSpan(slots, DAY, NOW, 1000, 1000)).toEqual({ from: 990, to: 1050 });
    expect(pickSpan(slots, DAY, NOW, 875, 875)).toEqual({ from: 870, to: 900 });
  });
  it("протягивание — в обе стороны, упирается в соседей и в 8 часов", () => {
    expect(pickSpan(slots, DAY, NOW, 845, 1100)).toEqual({ from: 840, to: 900 });
    expect(pickSpan(slots, DAY, NOW, 1100, 700)).toEqual({ from: 990, to: 1110 });
    expect(pickSpan([], "2026-12-24", NOW, 480, 1300)).toEqual({ from: 480, to: 960 });
    expect(pickSpan([], "2026-12-24", NOW, 1300, 100)).toEqual({ from: 825, to: 1305 });
  });
  it("на встрече и в прошлом бронировать нельзя", () => {
    expect(pickSpan(slots, DAY, NOW, 930, 930)).toBeNull();
    expect(pickSpan(slots, DAY, NOW, 600, 600)).toBeNull();
    expect(pickSpan([], "2026-12-22", NOW, 600, 700)).toBeNull();
  });
});
