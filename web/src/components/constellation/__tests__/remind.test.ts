import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOKING_REMIND, describeRemind, missedRemind, remindLabel, type Remind } from "../remind";
import RemindPicker from "../RemindPicker";

let host: HTMLElement;
let root: Root;
let value: Remind;

function Harness({ initial, startsAt }: { initial: Remind; startsAt?: number }) {
  const [remind, setRemind] = useState<Remind>(initial);
  value = remind;
  return createElement(RemindPicker, { value: remind, usual: BOOKING_REMIND, startsAt, onChange: setRemind });
}

const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
const press = (text: string) => act(() => Simulate.click(button(text)!));
const pressed = () => [...host.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent!.replace("✓ ", ""));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("подписи", () => {
  it("склоняет минуты, часы и дни", () => {
    expect([0, 1, 10, 22, 60, 90, 120, 300, 1440, 2880, 7200].map(remindLabel)).toEqual([
      "В момент начала", "За 1 минуту", "За 10 минут", "За 22 минуты", "За 1 час", "За 1 ч 30 мин", "За 2 часа",
      "За 5 часов", "За сутки", "За 2 дня", "За 5 дней",
    ]);
    expect(describeRemind([0, 60, 1440], BOOKING_REMIND)).toBe("за сутки, за 1 час и в момент начала");
    expect(describeRemind(null, BOOKING_REMIND)).toBe("за 10 минут и в момент начала");
    expect(describeRemind([], BOOKING_REMIND)).toBe("не напоминать");
  });

  it("замечает напоминания, которые уже опоздали", () => {
    expect(missedRemind([1440, 60, 0], BOOKING_REMIND, 2 * 3600_000, 0)).toEqual([1440]);
    expect(missedRemind(null, BOOKING_REMIND, 3600_000, 0)).toEqual([]);
  });
});

describe("RemindPicker", () => {
  it("несколько вариантов сразу и возврат к обычным", () => {
    act(() => root.render(createElement(Harness, { initial: null })));
    expect(pressed()).toEqual(["За 10 минут", "В момент начала"]);
    expect(button("Как обычно")).toBeUndefined();
    press("За сутки");
    press("За 10 минут");
    expect(value).toEqual([1440, 0]);
    press("Как обычно");
    expect(value).toBeNull();
  });

  it("своё время: Enter добавляет, лишнее не пускает", () => {
    act(() => root.render(createElement(Harness, { initial: [60], startsAt: Date.now() + 3 * 3600_000 })));
    press("Своё время");
    const input = host.querySelector<HTMLInputElement>('input[type="number"]')!;
    const unit = host.querySelector<HTMLSelectElement>("select")!;
    act(() => { unit.value = "days"; Simulate.change(unit); });
    act(() => { input.value = "31"; Simulate.change(input); });
    act(() => Simulate.keyDown(input, { key: "Enter" }));
    expect(value).toEqual([60]);
    act(() => { input.value = "2"; Simulate.change(input); });
    act(() => Simulate.keyDown(input, { key: "Enter" }));
    expect(value).toEqual([2880, 60]);
    expect(pressed()).toEqual(["За 2 дня", "За 1 час"]);
    expect(host.textContent).toContain("Уже не успеет: за 2 дня");
  });
});
