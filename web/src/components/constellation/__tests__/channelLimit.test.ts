import { describe, expect, it } from "vitest";
import type { StarDetail } from "../../../api/stars";
import { channelLimit, countsTowardLimit } from "../rules";

const star = (over: Partial<StarDetail>) => ({ kind: "gaming", ...over }) as StarDetail;

describe("лимит Планет и Спутников в сайдбаре", () => {
  it("временные Планеты и Зал ожидания в лимит не входят", () => {
    const planets = [
      ...Array.from({ length: 5 }, () => ({ temporary: false, room_kind: null })),
      { temporary: true, room_kind: null },
      { temporary: false, room_kind: "lobby" },
    ];
    expect(planets.filter(countsTowardLimit).length).toBe(5);
  });

  it("лимит берётся из Premium владельца, без него — базовый", () => {
    expect(channelLimit(star({}), "planet")).toBe(5);
    expect(channelLimit(star({ limits: { gaming_planets: 15, gaming_satellites: 10 } }), "planet")).toBe(15);
    expect(channelLimit(star({ limits: { gaming_satellites: 10 } }), "satellite")).toBe(10);
    expect(channelLimit(star({ limits: { gaming_planets: null } }), "planet")).toBeNull();
    expect(channelLimit(star({ kind: "work" }), "planet")).toBeNull();
  });
});
