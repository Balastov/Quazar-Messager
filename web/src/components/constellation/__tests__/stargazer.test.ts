import { describe, expect, it } from "vitest";
import {
  formatMinutes, formatPeriod, historyOf, loadExchanges, pendingLabel, plural, saveExchanges, type StargazerExchange,
} from "../stargazer";

describe("Звездочёт: подписи", () => {
  it("длительность в часах и минутах", () => {
    expect(formatMinutes(0)).toBe("меньше минуты");
    expect(formatMinutes(45)).toBe("45 мин");
    expect(formatMinutes(60)).toBe("1 ч");
    expect(formatMinutes(75)).toBe("1 ч 15 мин");
    expect(formatMinutes(null)).toBe("");
  });

  it("период", () => {
    expect(formatPeriod("2026-12-13", "2026-12-13")).toBe("13 декабря");
    expect(formatPeriod("2026-12-08", "2026-12-14")).toBe("8 – 14 декабря");
    expect(formatPeriod("2026-11-15", "2026-12-14")).toBe("15 ноября – 14 декабря");
    expect(formatPeriod(null, null)).toBe("за всё время");
  });

  it("склонения и ожидание", () => {
    expect(plural(1, "визит", "визита", "визитов")).toBe("1 визит");
    expect(plural(3, "визит", "визита", "визитов")).toBe("3 визита");
    expect(plural(12, "визит", "визита", "визитов")).toBe("12 визитов");
    expect(plural(21, "визит", "визита", "визитов")).toBe("21 визит");
    expect(pendingLabel(0)).toBe("Разбираю вопрос…");
    expect(pendingLabel(5)).toBe("Смотрю данные Звезды…");
  });
});

describe("Звездочёт: разговор", () => {
  const done = (id: string, answer = "ответ"): StargazerExchange => ({ id, question: `вопрос ${id}`, result: { answer, sources: [] } });

  it("история для уточнений — три последних ответа", () => {
    const items = [done("1"), done("2"), { id: "3", question: "ошибка", error: "нет" }, done("4"), done("5", "x".repeat(900))];
    const history = historyOf(items);
    expect(history.map((turn) => turn.question)).toEqual(["вопрос 2", "вопрос 4", "вопрос 5"]);
    expect(history[2].answer).toHaveLength(800);
  });

  it("хранит только завершённые ответы и чистит пустой разговор", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    saveExchanges("star", [done("1"), { id: "2", question: "ждёт" }], storage);
    expect(loadExchanges("star", storage).map((item) => item.id)).toEqual(["1"]);
    saveExchanges("star", [], storage);
    expect(store.size).toBe(0);
    store.set("qz.stargazer.bad", "{");
    expect(loadExchanges("bad", storage)).toEqual([]);
  });
});
