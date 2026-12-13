import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, expect, it, vi } from "vitest";
import { telescopeApi } from "../../../api/telescope";
import TelescopeComposer from "../TelescopeComposer";
import TelescopeView from "../TelescopeView";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const models = [
  { id: "qwen-flash", name: "Qwen 3.7 Flash" },
  { id: "private-reasoner", name: "Private Reasoner" },
];

afterEach(() => vi.restoreAllMocks());

it("submits remember me explicitly and clears the password from the form", async () => {
  vi.spyOn(telescopeApi, "session").mockResolvedValue({ connected: false, model: "qwen-flash" });
  const signIn = vi.spyOn(telescopeApi, "signIn").mockResolvedValue({} as never);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(TelescopeView, { starId: "star" })));
    const checkbox = host.querySelector<HTMLInputElement>('input[name="remember"]')!;
    expect(checkbox.checked).toBe(false);
    await act(async () => checkbox.click());
    expect(checkbox.checked).toBe(true);
    const password = host.querySelector<HTMLInputElement>('input[name="password"]')!;
    password.value = "test-password";
    await act(async () => Simulate.submit(host.querySelector("form")!));
    expect(signIn).toHaveBeenCalledWith("star", "test-password", true);
    expect(password.value).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("shows the sign-in penalty with its interval highlighted", async () => {
  vi.spyOn(telescopeApi, "session").mockResolvedValue({ connected: false, model: "qwen-flash" });
  const retryAt = new Date(Date.now() + 10 * 60_000);
  const config = { headers: new AxiosHeaders() };
  vi.spyOn(telescopeApi, "signIn").mockRejectedValue(new AxiosError("Forbidden", "ERR_BAD_REQUEST", config, null, {
    status: 403, statusText: "Forbidden", headers: {}, config,
    data: { detail: {
      message: "Неверный пароль Open WebUI. Повторить вход можно через 10 минут.",
      text: "Неверный пароль Open WebUI.", penalty: "10 минут", retry_at: retryAt.toISOString(),
    } },
  }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(TelescopeView, { starId: "star" })));
    host.querySelector<HTMLInputElement>('input[name="password"]')!.value = "guess";
    await act(async () => Simulate.submit(host.querySelector("form")!));
    const alerts = [...host.querySelectorAll('[role="alert"]')];
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toContain("Неверный пароль Open WebUI. Повторить вход можно через 10 минут");
    expect(alerts[0].querySelector("span")?.textContent).toBe("10 минут");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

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

it("scrolls an opened chat to its newest message and focuses the composer", async () => {
  vi.spyOn(telescopeApi, "session").mockResolvedValue({ connected: true, model: models[0].name });
  vi.spyOn(telescopeApi, "folders").mockResolvedValue([]);
  vi.spyOn(telescopeApi, "models").mockResolvedValue(models);
  vi.spyOn(telescopeApi, "list").mockResolvedValue({ chats: [{ id: "chat", title: "Чат", linked: true }], has_more: false });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1200);
  vi.spyOn(telescopeApi, "open").mockResolvedValue({
    id: "chat", title: "Чат", parent_id: "last", can_send: true,
    messages: Array.from({ length: 4 }, (_, index) => ({
      id: `message-${index}`, role: index % 2 ? "assistant" as const : "user" as const,
      text: `Сообщение ${index}`, model: index % 2 ? models[0].id : null,
    })),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(TelescopeView, { starId: "star" })));
    const chatButton = [...host.querySelectorAll("button")].find((button) => button.title.includes("Чат"));
    expect(chatButton).toBeDefined();
    await act(async () => chatButton!.click());
    const conversation = host.querySelector<HTMLElement>('[aria-label="Переписка"]')!;
    await act(async () => { await Promise.resolve(); });
    expect(conversation.scrollTop).toBe(1200);
    expect(document.activeElement).toBe(host.querySelector("#telescope-message"));
    // Ответ подписан названием модели из OWUI, а не её id.
    expect(host.querySelector(`[aria-label="Ответ ИИ (${models[0].name})"]`)).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("sends on Enter and keeps Shift+Enter for a new line", async () => {
  const onSend = vi.fn(async () => true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(TelescopeComposer, {
      starId: "star", chatId: "chat", models, modelId: models[0].id, onModelChange: vi.fn(),
      disabled: false, busy: false, onSend,
    })));
    const textarea = host.querySelector<HTMLTextAreaElement>("#telescope-message")!;
    const textSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      textSetter.call(textarea, "Первая строка");
      Simulate.change(textarea);
    });
    await act(async () => Simulate.keyDown(textarea, { key: "Enter", shiftKey: true }));
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => Simulate.keyDown(textarea, { key: "Enter" }));
    expect(onSend).toHaveBeenCalledWith("Первая строка", []);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("renders the answer markdown: tables, code and links", async () => {
  vi.spyOn(telescopeApi, "session").mockResolvedValue({ connected: true, model: models[0].name });
  vi.spyOn(telescopeApi, "folders").mockResolvedValue([]);
  vi.spyOn(telescopeApi, "models").mockResolvedValue(models);
  vi.spyOn(telescopeApi, "list").mockResolvedValue({ chats: [{ id: "chat", title: "Чат", linked: true }], has_more: false });
  vi.spyOn(telescopeApi, "open").mockResolvedValue({
    id: "chat", title: "Чат", parent_id: "a", can_send: true,
    messages: [
      { id: "q", role: "user", text: "Как?" },
      { id: "a", role: "assistant", model: models[0].id, text: [
        "### План", "", "| Шаг | Время |", "|---|---:|", "| Дамп | 2 мин |", "",
        "```bash", "docker compose up -d", "```", "", "См. [документацию](https://example.com/docs).",
      ].join("\n") },
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(TelescopeView, { starId: "star" })));
    const chatButton = [...host.querySelectorAll("button")].find((button) => button.title.includes("Чат"));
    await act(async () => chatButton!.click());
    const answer = host.querySelector('[aria-label^="Ответ ИИ"]')!;
    expect(answer.querySelector("h3, h4, h5")?.textContent).toBe("План");
    expect([...answer.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Шаг", "Время"]);
    expect(answer.querySelector("td + td")?.getAttribute("style")).toContain("right");
    expect(answer.querySelector("pre")?.textContent).toBe("docker compose up -d");
    const link = answer.querySelector<HTMLAnchorElement>("a[href='https://example.com/docs']");
    expect(link?.textContent).toBe("документацию");
    expect(link?.rel).toContain("noopener");
    expect(answer.textContent).not.toContain("|---|");
    expect(host.querySelector('[aria-label="Копировать ответ"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("starts a new chat in a folder and creates folders in OWUI", async () => {
  vi.spyOn(telescopeApi, "session").mockResolvedValue({ connected: true, model: models[0].name });
  vi.spyOn(telescopeApi, "folders").mockResolvedValue([{ id: "project", name: "Проект", linked: true }]);
  vi.spyOn(telescopeApi, "models").mockResolvedValue(models);
  vi.spyOn(telescopeApi, "list").mockResolvedValue({ chats: [], has_more: false });
  const createFolder = vi.spyOn(telescopeApi, "createFolder").mockResolvedValue({ id: "reports", name: "Отчёты", linked: true });
  const create = vi.spyOn(telescopeApi, "create").mockResolvedValue({
    id: "fresh", title: "New Chat", folder_id: "project", parent_id: "a", can_send: false, generating: true,
    messages: [{ id: "q", role: "user", text: "Составь план" }, { id: "a", role: "assistant", model: models[0].id, text: "" }],
  });
  vi.spyOn(telescopeApi, "open").mockResolvedValue({
    id: "fresh", title: "План релиза", folder_id: "project", parent_id: "a", can_send: true,
    messages: [{ id: "q", role: "user", text: "Составь план" }, { id: "a", role: "assistant", model: models[0].id, text: "Готово" }],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(TelescopeView, { starId: "star" })));
    // Пустая папка, созданная в Телескопе, видна сразу.
    expect(host.textContent).toContain("Проект");

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Новая папка"]')!.click());
    const name = host.querySelector<HTMLInputElement>('[aria-label="Название новой папки"]')!;
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      inputSetter.call(name, " Отчёты ");
      Simulate.change(name);
    });
    await act(async () => Simulate.submit(name.form!));
    expect(createFolder).toHaveBeenCalledWith("star", "Отчёты");
    expect(host.textContent).toContain("Отчёты");

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Новый чат в папке «Проект»"]')!.click());
    expect(host.querySelector<HTMLSelectElement>('[aria-label="Папка нового чата"]')!.value).toBe("project");
    expect(host.querySelector('[aria-label="Прикрепить файлы"]')).toBeNull();
    const textarea = host.querySelector<HTMLTextAreaElement>("#telescope-message")!;
    const textSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      textSetter.call(textarea, "Составь план");
      Simulate.change(textarea);
    });
    await act(async () => Simulate.keyDown(textarea, { key: "Enter" }));
    expect(create).toHaveBeenCalledWith("star", "Составь план", models[0].id, "project");
    expect(host.querySelector('[aria-label="Переписка"]')).not.toBeNull();
    expect(host.textContent).toContain("отвечает");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
