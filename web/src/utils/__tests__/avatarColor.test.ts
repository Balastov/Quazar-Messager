import { expect, it } from "vitest";
import { avatarColors } from "../avatarColor";

it("даёт одному имени один и тот же цвет", () => {
  expect(avatarColors("Мария Соколова")).toBe(avatarColors(" мария соколова "));
});

it("различает людей и не падает без имени", () => {
  const names = ["Мария Соколова", "Игорь Петров", "Ольга Ким", "Алексей Б.", "Пётр Орлов", "Анна Лис", "Офис", "Маркетинг"];
  expect(new Set(names.map(avatarColors)).size).toBeGreaterThan(2);
  expect(avatarColors("")).toContain("linear-gradient");
});
