import { describe, expect, it } from "vitest";
import { WAIT_PHRASE_INTERVAL_MS, phraseDeck } from "../telescopeWaitPhrases";

const PHRASES = ["I'll be back", "Тортик — это ложь", "Число 42", "Ложки не существует"];

describe("фразы ожидания Телескопа", () => {
  it("сменяются раз в 10 секунд", () => {
    expect(WAIT_PHRASE_INTERVAL_MS).toBe(10_000);
  });

  it("каждый круг показывает все фразы ровно по разу и без повтора на стыке", () => {
    for (let seed = 0; seed < 50; seed += 1) {
      let state = seed + 1;
      const random = () => ((state = (state * 16807) % 2147483647) / 2147483647);
      const next = phraseDeck(PHRASES, random);
      const shown = Array.from({ length: PHRASES.length * 5 }, () => next());
      for (let round = 0; round < 5; round += 1) {
        expect([...shown.slice(round * 4, round * 4 + 4)].sort()).toEqual([...PHRASES].sort());
      }
      shown.slice(1).forEach((phrase, index) => expect(phrase).not.toBe(shown[index]));
    }
  });

  it("порядок случайный", () => {
    const orders = new Set(Array.from({ length: 30 }, () => {
      const next = phraseDeck(PHRASES);
      return PHRASES.map(() => next()).join("|");
    }));
    expect(orders.size).toBeGreaterThan(1);
  });

  it("пустые и повторяющиеся строки не показываются, без фраз — ничего", () => {
    const next = phraseDeck(["  ", "Ева?..", "Ева?.. "]);
    expect([next(), next(), next()]).toEqual(["Ева?..", "Ева?..", "Ева?.."]);
    expect(phraseDeck([])()).toBeUndefined();
  });
});
