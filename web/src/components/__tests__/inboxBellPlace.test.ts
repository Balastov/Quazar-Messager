import { expect, it, vi } from "vitest";
vi.mock("../../ws/socket", () => ({ socket: { on: () => () => {}, onStatus: () => () => {}, send: () => {} } }));
const { floatingLeft } = await import("../InboxBell");

it("keeps the activity panel on screen wherever the bell is", () => {
  // Телефон 390px, колокольчик в колонке Звёзд слева: панель от левого края, целиком в экране.
  expect(floatingLeft({ left: 14, right: 58 }, 390)).toBe(14);
  // Колокольчик справа (Чаты, Звонки, Настройки): правым краем к колокольчику, как раньше.
  expect(floatingLeft({ left: 330, right: 374 }, 390)).toBe(374 - 360);
  expect(floatingLeft({ left: 1180, right: 1224 }, 1280)).toBe(1224 - 360);
  // Узкий экран: ширина min(360, экран − 16), не вылезает ни влево, ни вправо.
  const left = floatingLeft({ left: 200, right: 244 }, 320);
  expect(left).toBe(8);
});
