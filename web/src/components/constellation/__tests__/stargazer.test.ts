import { describe, expect, it } from "vitest";
import { formatMinutes, formatPeriod, mergeHistory, pendingLabel, plural, stargazerExamples, type StargazerExchange } from "../stargazer";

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

describe("Звездочёт: примеры вопросов", () => {
  it("про посещения комнат спрашивают только владелец и админы", () => {
    const visits = (role: string) => stargazerExamples(role).some((text) => text.includes("посещал"));
    expect(["owner", "admin", "moderator", "member"].map(visits)).toEqual([true, true, false, false]);
  });
});

describe("Звездочёт: история с сервера", () => {
  it("сервер задаёт историю, местные вопросы в работе и ошибки остаются в конце", () => {
    const current: StargazerExchange[] = [
      { id: "old", question: "старый", result: { answer: "a", sources: [] } },
      { id: "local-1", question: "ждёт", local: true },
      { id: "local-2", question: "не вышло", error: "нет", local: true },
    ];
    const server = [
      { id: "s1", question: "с телефона", created_at: "2026-12-14T09:00:00Z", result: { answer: "b", sources: [] } },
    ];
    expect(mergeHistory(server, current).map((item) => item.id)).toEqual(["s1", "local-1", "local-2"]);
    expect(mergeHistory([], [])).toEqual([]);
  });
});
