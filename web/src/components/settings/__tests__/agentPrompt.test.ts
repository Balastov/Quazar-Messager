import { describe, expect, it } from "vitest";
import type { AuditEntry } from "../../../api/stars";
import { auditText } from "../../constellation/audit";
import { agentPrompt, timeLeft } from "../agentPrompt";

describe("подключение ИИ-агента", () => {
  it("промпт: адрес API, код, обмен на ключ с явным разрешением и «запомни»", () => {
    const text = agentPrompt("https://quazar-msg.ru/", "QZA-ABCD-EFGH-JKMN-PQRS");
    expect(text).toContain("POST https://quazar-msg.ru/api/agent/v1/exchange");
    expect(text).toContain('{"code": "QZA-ABCD-EFGH-JKMN-PQRS"');
    expect(text).toContain("Обменять код на ключ и сохранить ключ — разрешаю.");
    expect(text).toContain("GET https://quazar-msg.ru/api/agent/v1/me");
    expect(text.split("\n").pop()).toMatch(/^Запомни:/);
  });

  it("агент без HTTP (ChatGPT в чате) не изображает подключение, а отправляет к коннектору", () => {
    const text = agentPrompt("https://quazar-msg.ru/", "QZA-ABCD-EFGH-JKMN-PQRS");
    expect(text).toContain("Если ты не можешь сам отправлять HTTP-запросы");
    expect(text).toContain("коннектор (MCP-сервер) https://quazar-msg.ru/api/mcp");
  });

  it("сколько ещё действует код", () => {
    const at = Date.parse("2026-12-02T12:00:00Z");
    expect(timeLeft("2026-12-02T12:09:40Z", at)).toBe("9:40");
    expect(timeLeft("2026-12-02T11:00:00Z", at)).toBe("0:00");
  });

  it("журнал Звезды подписывает действия агента", () => {
    const entry = (action: string, details: Record<string, unknown>): AuditEntry => ({
      id: "1", actor: { id: "u", username: "alexey", display_name: "Алексей" } as never, action, target: null,
      target_id: null, details, created_at: "2026-12-02T12:00:00Z",
    });
    expect(auditText(entry("agent_action", { what: "booking", title: "Планёрка", agent: "Claude" })))
      .toBe("Алексей забронировал(а) комнату «Планёрка» — через ИИ-агента «Claude»");
    expect(auditText(entry("transfer", { agent: "Claude" }))).toMatch(/через ИИ-агента «Claude»$/);
    expect(auditText(entry("transfer", {}))).not.toMatch(/агент/);
  });
});
