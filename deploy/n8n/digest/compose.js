// Ответ модели → сообщения для Спутника: номера новостей → ссылки, части не длиннее лимита вебхука.
const prepared = $("Отбираем новости").first().json;
const settings = $("Настройки и темы").first().json.settings;
const LIMIT = 3900; // вебхук Квазара обрезает текст после 4000 символов

function replyText(payload) {
  const result = payload && typeof payload === "object" ? (payload.result ?? payload) : null;
  if (!result || typeof result !== "object") return "";
  if (typeof result.response === "string") return result.response;
  const content = result.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(result.output)) {
    return result.output.filter((it) => it?.type === "message")
      .flatMap((it) => it.content || []).filter((p) => p?.type === "output_text").map((p) => p.text || "").join("");
  }
  return "";
}

// Причина сбоя простыми словами — видна прямо в Спутнике, без поиска по запускам n8n.
function whyNoAnswer(error) {
  if (!error) return "пустой ответ модели";
  const text = `${error.message || ""} ${error.description || ""}`;
  const code = text.match(/^\s*(\d{3})\b|status code (\d{3})/) || [];
  const status = Number(error.status || error.httpCode || code[1] || code[2]) || 0;
  if (status === 401 || status === 403 || /"code":\s*(10000|6003|6111)\b|Authentication error/.test(text)) {
    return "Cloudflare не принял токен — проверьте учётные данные в узле «ИИ пишет сводку»";
  }
  if (status === 429 || /"code":\s*4006\b|daily free allocation/i.test(text)) return "исчерпан дневной лимит Cloudflare";
  if (/timeout|ETIMEDOUT|ECONNABORTED|ECONNRESET/i.test(text)) return "Cloudflare не ответил вовремя";
  return status ? `ошибка Cloudflare ${status}` : "сбой запроса к Cloudflare";
}

const today = new Date().toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", weekday: "long", day: "numeric", month: "long" });
const header = `**${settings.title} · ${today}**`;
let body = replyText($input.first().json).trim()
  .replace(/^```[^\n]*\n?|\n?```$/g, "")
  .replace(/<think>[\s\S]*?<\/think>/g, "")
  .replace(/^#{1,6}\s*(.+)$/gm, "**$1**");

let text;
if (body) {
  const used = new Set();
  // [3][7] или [3, 7] в конце пункта → ссылки на статьи.
  body = body.replace(/(?:\s*\[(\d+(?:\s*,\s*\d+)*)\])+/g, (group) => {
    const urls = [...group.matchAll(/\d+/g)].map((m) => prepared.links[m[0]]).filter((u) => u && !used.has(u));
    urls.forEach((u) => used.add(u));
    return urls.length ? " " + urls.join(" ") : "";
  });
  text = `${header}\n\n${body.trim()}`;
} else {
  // Модель не ответила (лимит, сбой Cloudflare) — шлём хотя бы заголовки.
  const error = $input.first().json.error;
  const lines = [header, "", `_ИИ сегодня не ответил (${whyNoAnswer(error)}), вот свежие заголовки._`];
  for (const { topic, news } of prepared.fallback) {
    lines.push("", `**${topic}**`);
    lines.push(...(news.length ? news.map((it) => `- ${it.title} ${it.url}`) : ["- Свежих новостей нет"]));
  }
  if (error) console.log("Cloudflare:", JSON.stringify(error).slice(0, 500));
  text = lines.join("\n");
}
if (prepared.failed.length) text += `\n\n_Не ответили источники: ${prepared.failed.length}_`;

// Делим по абзацам (темам), чтобы тема не рвалась посередине; слишком длинный абзац — по строкам.
const chunks = [];
let current = "";
const push = (piece, sep) => {
  if (current && (current + sep + piece).length > LIMIT) {
    chunks.push(current);
    current = "";
  }
  if (piece.length > LIMIT) {
    for (const line of piece.split("\n")) push(line.slice(0, LIMIT), "\n");
    return;
  }
  current = current ? current + sep + piece : piece;
};
for (const paragraph of text.split(/\n{2,}/)) push(paragraph, "\n\n");
if (current) chunks.push(current);
return chunks.map((chunk) => ({ json: { text: chunk } }));
