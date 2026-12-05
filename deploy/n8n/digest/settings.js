// ===================== Настройки сводки — меняйте здесь =====================
const SETTINGS = {
  // Адрес вебхука Спутника: настройки Звезды → «Интеграции» → новый вебхук «Свой JSON».
  // В адресе есть токен — это секрет, не публикуйте сценарий с ним.
  webhookUrl: "https://quazar-msg.ru/api/hooks/ВСТАВЬТЕ_АДРЕС_ВЕБХУКА",
  // Cloudflare → Workers AI → «Use REST API» → Account ID (32 символа).
  cloudflareAccountId: "ВСТАВЬТЕ_ACCOUNT_ID",
  model: "@cf/openai/gpt-oss-120b",
  title: "Сводка",
  hours: 26,         // берём новости не старше стольких часов
  perTopic: 12,      // сколько свежих новостей по теме читает модель
  pointsPerTopic: 5, // сколько пунктов по теме в сводке, не больше
  style: "",         // пожелания к сводке своими словами: «короче», «больше цифр», «без политики»…
};

// Темы. name — заголовок в сводке; query — поиск по новостям (Bing News, можно «OR» и «-слово»);
// feeds — свои RSS-ленты сайтов (необязательно). У темы нужен query или feeds.
const TOPICS = [
  { name: "Искусственный интеллект", query: "нейросети OR искусственный интеллект" },
  { name: "Мессенджеры", query: "мессенджер" },
  // { name: "Хабр", feeds: ["https://habr.com/ru/rss/news/?fl=ru"] },
];
// ============================================================================

const out = [];
for (const topic of TOPICS) {
  const urls = [...(topic.feeds || [])];
  if (topic.query) {
    urls.unshift("https://www.bing.com/news/search?format=rss&mkt=ru-RU&setlang=ru-RU"
      + "&qft=" + encodeURIComponent('sortbydate="1"') + "&q=" + encodeURIComponent(topic.query));
  }
  for (const url of urls) out.push({ json: { topic: topic.name, url } });
}
if (!out.length) throw new Error("Добавьте хотя бы одну тему с query или feeds");
const settings = { ...SETTINGS, topics: TOPICS.map((t) => t.name) };
return out.map((item) => ({ json: { ...item.json, settings } }));
