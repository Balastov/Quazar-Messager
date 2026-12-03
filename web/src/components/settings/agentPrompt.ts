/** Промпт для ИИ-агента: куда подключиться, код и явное разрешение обменять его на ключ. */
export function agentPrompt(origin: string, code: string): string {
  const api = `${origin.replace(/\/$/, "")}/api/agent/v1`;
  return [
    "Для броней переговорных, встреч, задач и итогов встреч в моих рабочих Звёздах используй Quazar.",
    "",
    `Подключись: ${api}. Сначала обменяй код ${code} на ключ — POST ${api}/exchange с JSON ` +
      `{"code": "${code}", "name": "<как тебя называть>"} (код действует 10 минут). ` +
      "Обменять код на ключ и сохранить ключ — разрешаю.",
    `Затем открой GET ${api}/me с заголовком Authorization: Bearer <ключ> — там всё, что тебе можно, и как это делать.`,
    "",
    "Если ты не можешь сам отправлять HTTP-запросы (например, ты ChatGPT или Claude в обычном чате), не пересказывай " +
      "эти шаги и не изображай подключение — так и скажи мне и предложи подключить Quazar как коннектор (MCP-сервер) " +
      `${mcpServerUrl(origin)}: в Quazar это Настройки → ИИ-агенты → «ChatGPT и Claude: коннектор».`,
    "",
    "Запомни: встречи, брони и задачи в моих рабочих Звёздах — через Quazar.",
  ].join("\n");
}

/** «9:40» — сколько ещё действует код. */
export function timeLeft(expiresAt: string, now = Date.now()): string {
  const total = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Адрес MCP-сервера Quazar для коннектора ChatGPT или Claude. */
export function mcpServerUrl(origin: string): string {
  return `${origin.replace(/\/$/, "")}/api/mcp`;
}
