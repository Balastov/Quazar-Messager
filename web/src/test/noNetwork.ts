// В тестах настоящей сети нет. Раньше незамоканный запрос уходил на localhost:3000 и получал
// ECONNREFUSED когда придётся — иногда уже после конца файла, и тогда happy-dom ронял весь
// прогон («AsyncTaskManager has been aborted»; так падали выкладки 15.12). Теперь такой запрос
// сразу, внутри своего теста, получает ту же «ошибку сети», не трогая happy-dom.
// Тест, которому нужен ответ сервера, мокает http (src/api/client) или fetch сам.
import axios, { AxiosError, type AxiosAdapter } from "axios";

const blocked = (url: string) => `Сеть в тестах отключена: ${url}`;

// axios.create() копирует умолчания, а этот файл выполняется раньше импортов теста —
// поэтому и общий клиент http, и другие экземпляры axios получают этот адаптер.
const offlineAdapter: AxiosAdapter = config =>
  Promise.reject(new AxiosError(blocked(String(config.url)), AxiosError.ERR_NETWORK, config));
axios.defaults.adapter = offlineAdapter;

// vi.stubGlobal("fetch", …) в тесте подменяет это, а vi.unstubAllGlobals() возвращает обратно.
globalThis.fetch = (input: RequestInfo | URL) =>
  Promise.reject(new TypeError(blocked(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)));

// Прямой XMLHttpRequest и всё прочее, что идёт через сеть happy-dom.
const settings = (window as unknown as { happyDOM?: { settings?: { fetch?: { interceptor: unknown } } } }).happyDOM?.settings;
if (settings?.fetch) {
  settings.fetch.interceptor = {
    async beforeAsyncRequest({ request }: { request: Request }) {
      if (!/^https?:/.test(request.url)) return undefined;
      return new Response(JSON.stringify({ detail: blocked(request.url) }), { status: 503, headers: { "Content-Type": "application/json" } });
    },
  };
}
