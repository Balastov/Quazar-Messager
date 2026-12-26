import { describe, expect, it } from "vitest";
import { byPerson, digits, estimateFields, estimateHours, estimateText, spentMinutes, spentText } from "../taskHours";

describe("учёт времени в задачах", () => {
  it("оценке хватает одного поля, день — 8 часов", () => {
    expect(estimateHours("2", "")).toBe(16);
    expect(estimateHours("", "4")).toBe(4);
    expect(estimateHours("1", "12")).toBe(20);
    expect(estimateHours("", "")).toBeNull();
    expect(estimateHours("0", "0")).toBeNull();
  });

  it("показывает оценку днями и часами", () => {
    expect(estimateFields(20)).toEqual({ days: "2", hours: "4" });
    expect(estimateFields(null)).toEqual({ days: "", hours: "" });
    expect([estimateText(20), estimateText(16), estimateText(3)]).toEqual(["2 д 4 ч", "2 д", "3 ч"]);
  });

  it("считает и показывает списанное время", () => {
    expect(spentMinutes("1", "30")).toBe(90);
    expect(spentMinutes("", "45")).toBe(45);
    expect([spentText(90), spentText(120), spentText(5), spentText(0)]).toEqual(["1 ч 30 мин", "2 ч", "5 мин", "0 мин"]);
    expect(digits("1а2-34", 2)).toBe("12");
  });

  it("складывает записи по людям", () => {
    expect(byPerson([{ user_id: "a", minutes: 10 }, { user_id: "b", minutes: 30 }, { user_id: "a", minutes: 5 }]))
      .toEqual([["b", 30], ["a", 15]]);
  });
});
