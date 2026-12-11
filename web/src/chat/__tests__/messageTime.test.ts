import { expect, it } from "vitest";
import { messageTime, messageTimeBoundary, messageTimeTitle } from "../messageTime";

const now = new Date(2026, 10, 20, 12, 0);
const at = (...args: [number, number, number, number, number]) => new Date(...args).toISOString();

it("shows only the time when no date is asked for", () => {
  expect(messageTime(at(2026, 10, 20, 9, 5), false, now)).toBe("09:05");
});
it("adds day and month for this year's messages, including today", () => {
  expect(messageTime(at(2026, 10, 20, 9, 5), true, now)).toBe("20.11 09:05");
  expect(messageTime(at(2026, 0, 3, 23, 59), true, now)).toBe("03.01 23:59");
});
it("adds the year for messages from previous years", () => {
  expect(messageTime(at(2025, 11, 31, 0, 0), true, now)).toBe("31.12.2025 00:00");
});
it("gives the full date in the hover title", () => {
  expect(messageTimeTitle(at(2026, 10, 20, 14, 5))).toBe("20 ноября 2026 г., 14:05");
});
it("does not display invalid timestamps", () => {
  expect(messageTime("invalid", true, now)).toBe("");
  expect(messageTimeTitle("invalid")).toBe("");
});

it("labels the first message and the next calendar day, even across a short gap", () => {
  const first = at(2026, 11, 10, 23, 59);
  expect(messageTimeBoundary(first)).toBe("10 декабря 2026 г.");
  expect(messageTimeBoundary(at(2026, 11, 11, 0, 1), first)).toBe("11 декабря 2026 г.");
});

it("labels the next message after a break of at least 30 minutes on the same day", () => {
  const first = at(2026, 11, 10, 10, 0);
  expect(messageTimeBoundary(at(2026, 11, 10, 10, 29), first)).toBe("");
  expect(messageTimeBoundary(at(2026, 11, 10, 10, 30), first)).toBe("10:30");
  expect(messageTimeBoundary(at(2026, 11, 10, 18, 5), first)).toBe("18:05");
});

it("skips a malformed timestamp and restores the date after one", () => {
  const valid = at(2026, 11, 10, 10, 0);
  expect(messageTimeBoundary("invalid", valid)).toBe("");
  expect(messageTimeBoundary(valid, "invalid")).toBe("10 декабря 2026 г.");
});
