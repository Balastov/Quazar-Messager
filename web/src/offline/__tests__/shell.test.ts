import source from "../../../public/sw.js?raw";
import { expect, it, vi } from "vitest";

const SITE = "https://quazar-msg.ru";
const key = (request: string | Request) => { const url = new URL(typeof request === "string" ? request : request.url, SITE); return url.pathname + url.search; };

function worker(network: (url: string) => Promise<Response>) {
  const handlers: Record<string, (event: any) => void> = {};
  const store = new Map<string, Response>();
  const cache = {
    match: async (request: string | Request) => store.get(key(request))?.clone(),
    put: async (request: string | Request, response: Response) => { store.set(key(request), response); },
    delete: async (request: string | Request) => store.delete(key(request)),
    keys: async () => [...store.keys()].map(path => new Request(SITE + path)),
  };
  const fetch = vi.fn((request: string | Request) => network(key(request)));
  const self = {
    addEventListener: (name: string, handler: (event: any) => void) => { handlers[name] = handler; },
    registration: { scope: SITE + "/" },
    clients: { claim: async () => undefined, matchAll: async () => [] },
    caches: { open: async () => cache, keys: async () => ["quazar-shell-v0", "quazar-shell-v1"], delete: vi.fn(async () => true) },
    fetch,
    skipWaiting: () => undefined,
  };
  new Function("self", source)(self);
  const request = async (path: string, mode = "navigate") => {
    let response: Promise<Response> | undefined;
    const pending: Promise<unknown>[] = [];
    handlers.fetch({ request: { url: SITE + path, method: "GET", mode, headers: new Headers() },
      respondWith: (value: Promise<Response>) => { response = value; }, waitUntil: (p: Promise<unknown>) => pending.push(p) });
    return { response, pending };
  };
  const activate = async () => { const pending: Promise<unknown>[] = []; handlers.activate({ waitUntil: (p: Promise<unknown>) => pending.push(p) }); await Promise.all(pending); };
  const serve = (next: (url: string) => Promise<Response>) => fetch.mockImplementation((request: string | Request) => next(key(request)));
  return { request, activate, store, fetch, serve, self };
}

const page = (text: string, status = 200) => new Response(text, { status, headers: { "content-type": "text/html" } });
const files = (list: string[]) => new Response(JSON.stringify({ files: list }), { headers: { "content-type": "application/json" } });
const never = () => new Promise<Response>(() => undefined);

function site(html = "<div>new</div>", assets = ["/assets/index-new.js", "/fonts/quazar-onest.woff?v=1"]) {
  return async (url: string) => {
    if (url === "/shell-assets.json") return files(assets);
    if (url.startsWith("/assets/") || url.startsWith("/fonts/")) return new Response("file " + url);
    return page(html);
  };
}

it("saves the page and the whole build when the worker starts, dropping old build files", async () => {
  const w = worker(site());
  w.store.set("/assets/index-old.js", new Response("old"));
  await w.activate();
  expect([...w.store.keys()].sort()).toEqual(["/", "/assets/index-new.js", "/fonts/quazar-onest.woff?v=1"]);
  expect(w.self.caches.delete).toHaveBeenCalledWith("quazar-shell-v0");
});

it("opens the saved page when the server hangs or fails, and the fresh one when it answers", async () => {
  const w = worker(site("<div>saved</div>"));
  await w.activate();
  w.serve(never);
  vi.useFakeTimers();
  const hung = await w.request("/chats");
  await vi.advanceTimersByTimeAsync(4000);
  vi.useRealTimers();
  expect(await (await hung.response!).text()).toBe("<div>saved</div>");

  w.serve(async () => page("Bad gateway", 502));
  expect(await (await (await w.request("/")).response!).text()).toBe("<div>saved</div>");

  w.serve(async () => { throw new TypeError("Failed to fetch"); });
  expect(await (await (await w.request("/")).response!).text()).toBe("<div>saved</div>");

  w.serve(site("<div>fresh</div>"));
  const fresh = await w.request("/");
  expect(await (await fresh.response!).text()).toBe("<div>fresh</div>");
  await Promise.all(fresh.pending);
  expect(await w.store.get("/")!.clone().text()).toBe("<div>fresh</div>");
});

it("behaves like a normal site on the very first visit", async () => {
  const w = worker(async () => { throw new TypeError("Failed to fetch"); });
  const { response } = await w.request("/");
  await expect(response!).rejects.toThrow("Failed to fetch");
});

it("never answers server addresses, files or API calls from the saved copy", async () => {
  const w = worker(site());
  await w.activate();
  for (const path of ["/api/users/me", "/media/a.jpg", "/ws", "/desktop-updates/latest.yml", "/.well-known/assetlinks.json", "/Quazar.exe"]) {
    expect((await w.request(path)).response, path).toBeUndefined();
  }
  expect((await w.request("/api/chats", "cors")).response).toBeUndefined();
});

it("serves build files from the saved copy without asking the server", async () => {
  const w = worker(site());
  await w.activate();
  w.fetch.mockClear();
  w.serve(never);
  const { response } = await w.request("/assets/index-new.js", "cors");
  expect(await (await response!).text()).toBe("file /assets/index-new.js");
  expect(w.fetch).not.toHaveBeenCalled();
});
