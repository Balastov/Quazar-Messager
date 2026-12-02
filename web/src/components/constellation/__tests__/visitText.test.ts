import { describe, expect, it } from "vitest";
import { visitEndedBadly, visitWhen } from "../visitText";

const at = (h: number, m: number, d = 21) => new Date(2026, 10, d, h, m).toISOString();

describe("подписи посещений комнат", () => {
  it("показывает время входа, выхода и длительность", () => {
    expect(visitWhen(at(14, 0), at(15, 12))).toBe("21.11, 14:00–15:12 · 1 ч 12 мин");
    expect(visitWhen(at(23, 50), at(0, 30, 22))).toBe("21.11, 23:50 – 22.11, 00:30 · 40 мин");
  });

  it("визит без выхода — человек ещё в комнате", () => {
    expect(visitWhen(at(14, 0), null, new Date(2026, 10, 21, 14, 25))).toBe("21.11, с 14:00 · сейчас в комнате (25 мин)");
  });

  it("выход не по кнопке выделяется", () => {
    expect(visitEndedBadly("left")).toBe(false);
    expect(visitEndedBadly("removed")).toBe(false);
    expect(["aborted", "lost", "server_restart", "voice_restart"].every(visitEndedBadly)).toBe(true);
  });
});
