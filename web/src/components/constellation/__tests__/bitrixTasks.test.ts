import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { bitrixTasksApi } from "../../../api/bitrixTasks";
import BitrixTaskSettings from "../BitrixTaskSettings";
import BitrixTaskStatus from "../BitrixTaskStatus";

it("requires the portal, project and responsible profile before saving the Star's settings", async () => {
  const get = vi.spyOn(bitrixTasksApi, "get").mockResolvedValue(null);
  const save = vi.spyOn(bitrixTasksApi, "save").mockResolvedValue({
    portal: "https://team.bitrix24.ru", project_url: "https://team.bitrix24.ru/workgroups/group/1/",
    responsible_url: "https://team.bitrix24.ru/company/personal/user/2/", enabled: true, webhook_saved: true, revision: 1,
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(BitrixTaskSettings, { starId: "star-1" })));
    expect(get).toHaveBeenCalledWith("star-1");
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const inputs = [...host.querySelectorAll<HTMLInputElement>('input[type="url"]')];
    expect(inputs.map((input) => input.required)).toEqual([true, true, true]);
    expect(submit.disabled).toBe(true);
    const inputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const enter = async (input: HTMLInputElement, value: string) => {
      await act(async () => {
        inputValue.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await enter(inputs[0], "https://team.bitrix24.ru");
    await enter(inputs[1], "https://team.bitrix24.ru/workgroups/group/1/");
    expect(submit.disabled).toBe(true);
    await enter(inputs[2], "https://team.bitrix24.ru/company/personal/user/2/");
    const key = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await enter(key, "https://team.bitrix24.ru/rest/99/test-webhook/");
    await act(async () => host.querySelector<HTMLInputElement>('[role="switch"]')!.click());
    await act(async () => submit.click());
    expect(save).toHaveBeenCalledWith("star-1", {
      portal: inputs[0].value, project_url: inputs[1].value, responsible_url: inputs[2].value,
      enabled: true, revision: 0, webhook: "https://team.bitrix24.ru/rest/99/test-webhook/",
    });
    expect(key.value).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("announces the three Bitrix states in addition to the colored dots", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement("div", {},
      createElement(BitrixTaskStatus), createElement(BitrixTaskStatus, { status: "sent" }),
      createElement(BitrixTaskStatus, { status: "failed" }),
    )));
    expect([...host.querySelectorAll("[data-state]")].map((node) => node.getAttribute("data-state"))).toEqual([
      "unsent", "sent", "failed",
    ]);
    expect([...host.querySelectorAll('[role="img"]')].map((node) => node.getAttribute("aria-label"))).toEqual([
      "В Б24 не отправляли", "Создана в Б24", "Создание в Б24 не подтверждено",
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
