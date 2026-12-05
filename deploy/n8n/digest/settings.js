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
  perTopic: 24,      // сколько свежих новостей по теме читает модель (поровну от каждого источника)
  pointsPerTopic: 5, // сколько пунктов по теме в сводке, не больше
  // Для кого сводка и что в ней важно — модель отбирает новости по этому описанию.
  style: "Читатель — руководитель небольшой команды разработки (Python/FastAPI, React, React Native, Electron, WebRTC). "
    + "Важно: новые инструменты и крупные версии, новые подходы к привычным инструментам, ИИ в работе разработчика; "
    + "новые LLM, их цены и лимиты, новые игроки на рынке; развитие ИИ в России. "
    + "Пропускай: политику, финансы и биржи, потребительские гаджеты, игры, курсы, вакансии, рекламные статьи. "
    + "Если речь о ценах или лимитах — назови цифры. Английские новости пересказывай по-русски.",
};

// Темы. name — заголовок в сводке; query — поиск по русским новостям (Bing News): строка или список
// коротких запросов — сложные с OR Bing понимает плохо; feeds — RSS-ленты сайтов. Нужно query или feeds.
const TOPICS = [
  {
    name: "LLM: модели, цены, игроки",
    feeds: [
      "https://openai.com/news/rss.xml",
      "https://blog.google/technology/ai/rss/",
      "https://huggingface.co/blog/feed.xml",
      "https://simonwillison.net/atom/everything/",
      "https://the-decoder.com/feed/",
      "https://www.latent.space/feed",
    ],
  },
  {
    name: "Инструменты и подходы",
    feeds: [
      "https://github.blog/changelog/feed/",
      "https://hnrss.org/frontpage?points=300",
      "https://feed.infoq.com/",
      "https://thenewstack.io/feed/",
      "https://martinfowler.com/feed.atom",
      "https://newsletter.pragmaticengineer.com/feed",
      "https://habr.com/ru/rss/hubs/programming/articles/?fl=ru",
      "https://habr.com/ru/rss/hubs/devops/articles/?fl=ru",
    ],
  },
  {
    name: "ИИ в России",
    query: ["GigaChat", "YandexGPT", "Алиса AI", "российские нейросети"],
    feeds: ["https://habr.com/ru/rss/hubs/artificial_intelligence/articles/?fl=ru"],
  },
  // Конкуренты Квазара — уберите «//» в начале строки, чтобы включить:
  // { name: "Корпоративные мессенджеры", query: ["корпоративный мессенджер", "мессенджер MAX"] },
];
// ============================================================================

const out = [];
for (const topic of TOPICS) {
  const queries = [].concat(topic.query || []);
  const urls = queries.map((q) => "https://www.bing.com/news/search?format=rss&mkt=ru-RU&setlang=ru-RU"
    + "&qft=" + encodeURIComponent('sortbydate="1"') + "&q=" + encodeURIComponent(q));
  urls.push(...(topic.feeds || []));
  for (const url of urls) out.push({ json: { topic: topic.name, url } });
}
if (!out.length) throw new Error("Добавьте хотя бы одну тему с query или feeds");
const settings = { ...SETTINGS, topics: TOPICS.map((t) => t.name) };
return out.map((item) => ({ json: { ...item.json, settings } }));
