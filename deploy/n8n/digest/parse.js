// Ленты → свежие новости по темам, без повторов → запрос к модели.
const sources = $("Настройки и темы").all().map((item) => item.json);
const settings = sources[0].settings;
const since = Date.now() - settings.hours * 3600 * 1000;
const tz = "Europe/Moscow";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", laquo: "«", raquo: "»", mdash: "—", ndash: "–", hellip: "…" };
const decode = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
const clean = (s) => decode(decode(s || "").replace(/<[^>]*>/g, " ")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : "";
};
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

function linkOf(block) {
  let link = clean(tag(block, "link")) || decode((block.match(/<link\b[^>]*href="([^"]+)"/i) || [])[1] || "");
  // Bing отдаёт свою переадресацию, сама статья — в параметре url. URL() в Code-узле n8n нет.
  const target = /^https?:\/\/(?:www\.)?bing\.com\//i.test(link) && link.match(/[?&]url=([^&#]+)/);
  if (target) {
    try { link = decodeURIComponent(target[1]); } catch { return ""; }
  }
  // Метки utm_* только удлиняют ссылку в сообщении.
  link = link.replace(/[?&]utm_[^&#]*/g, "").replace(/^([^?#]*)&/, "$1?");
  return /^https?:\/\/[^\s"<>]+$/i.test(link) ? link : "";
}
const hostOf = (url) => (url.match(/^https?:\/\/(?:www\.)?([^/?#:]+)/i) || [])[1] || "";

const byTopic = new Map(settings.topics.map((name) => [name, []]));
const seen = new Set();
const failed = [];
let answered = 0;

$input.all().forEach((item, i) => {
  const paired = Array.isArray(item.pairedItem) ? item.pairedItem[0] : item.pairedItem;
  const source = sources[paired?.item ?? i];
  const xml = item.json.xml;
  if (typeof xml !== "string" || !/<(rss|feed|rdf)/i.test(xml)) {
    failed.push(source.url);
    return;
  }
  answered++;
  for (const block of xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || []) {
    const title = clean(tag(block, "title"));
    const url = linkOf(block);
    if (!title || !url) continue;
    const raw = tag(block, "pubDate") || tag(block, "published") || tag(block, "updated") || tag(block, "dc:date");
    const time = raw ? Date.parse(clean(raw)) : NaN;
    if (!Number.isNaN(time) && time < since) continue;
    const key = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 80);
    if (seen.has(key) || seen.has(url)) continue;
    seen.add(key);
    seen.add(url);
    const site = clean(tag(block, "News:Source") || tag(block, "source")) || hostOf(url);
    byTopic.get(source.topic)?.push({ src: source.url, title, url, site, time, about: clean(tag(block, "description") || tag(block, "summary")) });
  }
});

// Поровну от каждого источника: частая лента (Хабр — десятки статей в сутки) не вытесняет редкие блоги.
const newest = (a, b) => (b.time || 0) - (a.time || 0);
function pickFair(news, limit) {
  const bySource = new Map();
  for (const it of [...news].sort(newest)) {
    if (!bySource.has(it.src)) bySource.set(it.src, []);
    bySource.get(it.src).push(it);
  }
  const lists = [...bySource.values()];
  const picked = [];
  for (let round = 0; picked.length < limit && lists.some((list) => list.length > round); round++) {
    for (const list of lists) if (list.length > round && picked.length < limit) picked.push(list[round]);
  }
  return picked.sort(newest);
}

if (!answered) throw new Error("Ни один источник новостей не ответил: " + failed.join(", "));

const links = {};
const fallback = [];
const parts = [];
let n = 0;
for (const [topic, news] of byTopic) {
  const picked = pickFair(news, settings.perTopic);
  parts.push(`## ${topic}`);
  if (!picked.length) parts.push("(свежих новостей нет)");
  for (const it of picked) {
    n++;
    links[n] = it.url;
    const when = Number.isNaN(it.time) ? "" : ", " + new Date(it.time).toLocaleString("ru-RU", { timeZone: tz, day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    parts.push(`[${n}] ${cut(it.title, 200)} (${it.site}${when})` + (it.about ? `\n${cut(it.about, 300)}` : ""));
  }
  fallback.push({ topic, news: picked.slice(0, settings.pointsPerTopic).map((it) => ({ title: cut(it.title, 160), url: it.url })) });
}
if (!n) return []; // за сутки ничего — сводку не шлём

const today = new Date().toLocaleDateString("ru-RU", { timeZone: tz, day: "numeric", month: "long", year: "numeric", weekday: "long" });
const system = [
  "Ты готовишь утреннюю сводку новостей на русском для чата в мессенджере.",
  "Пиши только по новостям из списка, ничего не придумывай и не добавляй от себя.",
  `Для каждой темы из списка: строка с названием темы жирным (**Тема**), затем до ${settings.pointsPerTopic} самых важных пунктов.`,
  "Пункт — строка «- », одно-два коротких предложения: что случилось и почему это важно. В конце пункта — номер новости в квадратных скобках, например [3]; если пункт объединяет несколько новостей об одном — [3][7].",
  "Повторы одной новости из разных источников объединяй. Рекламу, мелочи и пересказы старого пропускай.",
  "Если по теме нет ничего важного, напиши под ней «- Ничего важного».",
  "Разметка: только **жирный** и списки «- ». Без заголовков с #, без таблиц, без ссылок и адресов — ссылки подставит программа по номерам.",
  "Без вступления и заключения.",
  settings.style ? `Пожелания читателя: ${settings.style}` : "",
].filter(Boolean).join("\n");
const user = `Сегодня: ${today}\n\n${parts.join("\n\n")}`;

return [{
  json: {
    request: { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 6000, temperature: 0.3 },
    links,
    fallback,
    failed,
  },
}];
