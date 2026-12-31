import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { guideApi, type ConvertPlan } from "../../../api/guide";
import type { StarDetail } from "../../../api/stars";
import { useStarsStore } from "../../../store/stars";
import ConvertDialog, { losses, strangers } from "../guide/ConvertDialog";

const plan: ConvertPlan = {
  teacher_id: "t", teacher_name: "Анна", business: true, lobbies: 1, tasks: 0, recordings: 2, bots: 0, guest_links: 1,
  members: [{ user_id: "a", name: "Соня", username: "s", role: "member" }, { user_id: "b", name: "Помощник", username: "p", role: "admin" }],
  channels: [{ id: "room", name: "Уроки", kind: "planet", messages: 12, authors: ["a", "b"], others: false }],
};
let box: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(guideApi, "convertPlan").mockResolvedValue(plan);
  vi.spyOn(guideApi, "convert").mockResolvedValue();
  useStarsStore.setState({ refreshStar: vi.fn(async () => {}) });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await act(async () => root.render(createElement(ConvertDialog, { detail: { id: "s", name: "Английский" } as StarDetail, onClose: vi.fn(), onDone: vi.fn() })));
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); vi.restoreAllMocks(); });

const fill = (label: string, value: string) => act(async () => {
  const el = box.querySelector<HTMLInputElement | HTMLSelectElement>(label)!;
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const submit = () => box.querySelector<HTMLButtonElement>("button[type=submit]")!;

it("по умолчанию ученикам — новые Комнаты, общая — в архив; без названия Звезды не переводит", async () => {
  expect(box.textContent).toContain("архив, ученики его не увидят: «Уроки» (12 сообщений)");
  expect(box.textContent).toContain("записи и итоги встреч: 2, действующие гостевые ссылки: 1");
  expect(submit().disabled).toBe(true);
  await fill("input[placeholder='Английский']", "Английский");
  await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(guideApi.convert).toHaveBeenCalledWith("s", [{ user_id: "a", name: "Соня", channel_id: null, history: false }]);
});

it("отдают общую Комнату с историей — предупреждает о чужой переписке", async () => {
  await fill("select", "room");
  expect(box.textContent).not.toContain("Останется вам как архив");
  expect(box.querySelector("[role=alert]")).toBeNull();
  await act(async () => { box.querySelector<HTMLInputElement>("input[type=checkbox]")!.click(); });
  expect(box.querySelector("[role=alert]")!.textContent).toContain("Соня увидит их переписку");
});

it("чужие в Комнате — все, кроме семьи; потери — только те, что есть", () => {
  expect(strangers(plan.channels[0], ["a", "b"])).toBe(false);
  expect(strangers({ ...plan.channels[0], others: true }, ["a", "b"])).toBe(true);
  expect(losses({ ...plan, recordings: 0, guest_links: 0 })).toEqual([]);
});
