import { describe, expect, it } from "vitest";
import { reconnectDelay } from "../socket";

describe("reconnectDelay", () => {
  it("первая попытка — через 1,5–3 секунды", () => {
    expect(reconnectDelay(0, () => 0)).toBe(1500);
    expect(reconnectDelay(0, () => 1)).toBe(3000);
  });

  it("каждая следующая неудача удваивает паузу, но не больше 30 секунд", () => {
    expect(reconnectDelay(1, () => 1)).toBe(6000);
    expect(reconnectDelay(2, () => 1)).toBe(12000);
    expect(reconnectDelay(3, () => 1)).toBe(24000);
    expect(reconnectDelay(4, () => 1)).toBe(30000);
    expect(reconnectDelay(50, () => 1)).toBe(30000);
  });

  it("разброс не даёт всем клиентам переподключиться одновременно", () => {
    const delays = new Set([0.1, 0.4, 0.7, 0.9].map((r) => reconnectDelay(2, () => r)));
    expect(delays.size).toBe(4);
  });
});
