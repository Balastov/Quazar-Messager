import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { telescopeApi } from "../../../api/telescope";
import TelescopeComposer from "../TelescopeComposer";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const models = [
  { id: "qwen-flash", name: "Qwen 3.7 Flash" },
  { id: "private-reasoner", name: "Private Reasoner" },
];

afterEach(() => vi.restoreAllMocks());

it("shows available models and sends the selected model with the message", async () => {
  const onModelChange = vi.fn();
  const onSend = vi.fn(async (text: string, receipts: string[]) => {
    await telescopeApi.send("star", "chat", "parent", text, models[1].id, receipts);
    return true;
  });
  const send = vi.spyOn(telescopeApi, "send").mockResolvedValue({} as never);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(TelescopeComposer, {
      starId: "star", chatId: "chat", models, modelId: models[0].id, onModelChange,
      disabled: false, busy: false, onSend,
    })));
    const select = host.querySelector<HTMLSelectElement>("#telescope-model")!;
    expect([...select.options].map((option) => option.text)).toEqual(models.map((model) => model.name));
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(select, models[1].id);
      Simulate.change(select);
    });
    expect(onModelChange).toHaveBeenCalledWith(models[1].id);
    const textarea = host.querySelector<HTMLTextAreaElement>("#telescope-message")!;
    const textSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      textSetter.call(textarea, "Проверь данные");
      Simulate.change(textarea);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(onSend).toHaveBeenCalledWith("Проверь данные", []);
    expect(send).toHaveBeenCalledWith("star", "chat", "parent", "Проверь данные", models[1].id, []);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("does not allow submitting with no available models", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(TelescopeComposer, {
      starId: "star", chatId: "chat", models: [], modelId: "", onModelChange: vi.fn(),
      disabled: true, busy: false, onSend: vi.fn(async () => true),
    })));
    expect(host.textContent).toContain("Нет доступных моделей");
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
