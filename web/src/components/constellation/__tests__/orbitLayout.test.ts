import { describe, expect, it } from "vitest";
import { ORBIT_MAX, orbitLayout, planetColor } from "../orbitLayout";

describe("орбита Комнаты", () => {
  it("вы — внизу, никто ни на кого не наезжает и не выходит за край", () => {
    for (let width = 300; width <= 1400; width += 20) {
      for (let count = 1; count <= ORBIT_MAX; count++) {
        const at = orbitLayout(width, count);
        if (!at) continue;
        expect(at.seats).toHaveLength(count);
        expect(at.seats[0].x).toBeCloseTo(width / 2);
        expect(Math.max(...at.seats.map((p) => p.y))).toBeCloseTo(at.seats[0].y);
        at.seats.forEach((p, i) => {
          expect(p.x - at.cell / 2).toBeGreaterThanOrEqual(-0.5);
          expect(p.x + at.cell / 2).toBeLessThanOrEqual(width + 0.5);
          expect(p.y - at.face / 2).toBeGreaterThanOrEqual(0);
          expect(p.y + at.face / 2 + 52).toBeLessThanOrEqual(at.height);
          for (const q of at.seats.slice(i + 1))
            expect(Math.abs(p.x - q.x) >= at.cell || Math.abs(p.y - q.y) >= at.face + 52).toBe(true);
        });
      }
    }
  });

  it("на компьютере хватает места восьмерым, на телефоне — шестерым", () => {
    for (let count = 1; count <= 8; count++) expect(orbitLayout(700, count), `${count}`).not.toBeNull();
    for (let count = 1; count <= 6; count++) expect(orbitLayout(358, count), `${count}`).not.toBeNull();
  });

  it("девятерым и в совсем узком окне — карточки", () => {
    expect(orbitLayout(1200, ORBIT_MAX + 1)).toBeNull();
    expect(orbitLayout(250, 2)).toBeNull();
    expect(orbitLayout(0, 2)).toBeNull();
  });

  it("цвет планеты считается как в Quazar Next", () => {
    // "p1".hashCode() = 3521 → 3521 % 5 = 1
    expect(planetColor("p1")).toBe("#1f9e86");
    expect(planetColor("")).toBe("#8b4dff");
  });
});
