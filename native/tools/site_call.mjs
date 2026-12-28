// Сайт в настоящем Chrome на другом конце провода: отвечает приложению, договаривает, перезванивает сам и заходит в Комнату.
//   node native/tools/site_call.mjs [папка для снимков]
// Нужны test_server.py с LiveKit на порту 8000, собранный сайт (`npx vite build && npx vite preview --port 3000` в web/) и playwright. Пару ему составляет
// JourneyTest.callsWithTheSite на эмуляторе. Вместо микрофона Chrome подаёт писк, вместо камеры — рисованную картинку:
// их приложение и должно услышать и увидеть.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, rmSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
const { chromium } = require("playwright-core");
const TOURS = ["main", "stars", "star", "star_work", "star_game", "settings", "agents"];
const site = "http://localhost:3000", out = process.argv[2] ?? "site-call";
mkdirSync(out, { recursive: true });
rmSync(`${out}/heard`, { force: true });

const browser = await chromium.launch({
  ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  // Для эмулятора этот компьютер — 10.0.2.2, и сервер зовёт в LiveKit по этому адресу всех.
  args: ["--host-resolver-rules=MAP 10.0.2.2 127.0.0.1", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
// Правила страницы (CSP) пускают только к серверам Quazar, а LiveKit у проверки свой.
const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 1200, height: 800 }, locale: "ru-RU", timezoneId: "Europe/Moscow" })).newPage();
page.setDefaultTimeout(30_000);
page.on("console", (m) => { if (m.type() === "error") console.log("Сайт:", m.text().slice(0, 300)); });
await page.addInitScript(() => {
  const Real = window.RTCPeerConnection;
  window.links = [];
  window.RTCPeerConnection = class extends Real { constructor(...a) { super(...a); window.links.push(this); } };
  // У Chrome без окна экрана нет: показываем нарисованный — широкий, с меняющимися цифрами.
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 1600, height: 900 }), pen = canvas.getContext("2d");
    let n = 0;
    setInterval(() => { pen.fillStyle = "#0b3d2e"; pen.fillRect(0, 0, 1600, 900); pen.fillStyle = "#fff"; pen.font = "120px sans-serif"; pen.fillText(`Экран ${++n}`, 500, 480); }, 200);
    return canvas.captureStream(5);
  };
});

const step = async (name) => { console.log(`Сайт: ${name}`); await page.screenshot({ path: `${out}/${name}.png` }); };
/** Сколько звуковых пакетов или кадров прошло в последнем разговоре. В Комнате соединений два, поэтому там считаем во всех. */
const count = (type, kind, field, inRoom = false) => page.evaluate(async ([type, kind, field, inRoom]) => {
  let sum = 0;
  for (const link of window.links.slice(inRoom ? 0 : -1).filter((l) => l.connectionState !== "closed"))
    for (const s of (await link.getStats()).values()) if (s.type === type && s.kind === kind) sum += s[field] ?? 0;
  return sum;
}, [type, kind, field, inRoom]);
async function reach(what, least, ...stat) {
  const until = Date.now() + 30_000;
  while ((await count(...stat)) < least) {
    if (Date.now() > until) throw new Error(`${what}: только ${await count(...stat)} из ${least}`);
    await page.waitForTimeout(200);
  }
}
const press = (label) => page.getByLabel(label, { exact: true }).first().dispatchEvent("click");
async function talking() {
  await page.getByLabel("Завершить", { exact: true }).first().waitFor();
  await reach("звук от приложения", 50, "inbound-rtp", "audio", "packetsReceived");
}

try {
  const login = await fetch("http://127.0.0.1:8000/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "+79990000003", password: "quazar-test-1" }),
  });
  const { access_token: token } = await login.json();
  const user = await (await fetch("http://127.0.0.1:8000/api/users/me", { headers: { Authorization: `Bearer ${token}` } })).json();
  // Комнаты есть только у своих: Галя, владелица Звезды, зовёт Каролину.
  const galya = await (await fetch("http://127.0.0.1:8000/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "+79990000007", password: "quazar-test-1" }),
  })).json();
  const as = (who, path, body) => fetch(`http://127.0.0.1:8000/api${path}`, {
    method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${who}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body),
  }).then(async (r) => { if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.json(); });
  const office = (await as(galya.access_token, "/stars")).find((s) => s.name === "Квазар Офис");
  const invite = await as(galya.access_token, `/stars/${office.id}/invites`, {});
  await as(token, `/star-invites/${invite.code}/join`, {});
  // Обучение новичка закрыло бы экран звонка.
  for (const tour of TOURS) await fetch(`http://127.0.0.1:8000/api/users/me/tutorials/${tour}`, {
    method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ state: "dismissed" }),
  }).then((r) => { if (!r.ok) throw new Error(`обучение ${tour}: ${r.status}`); });
  await page.goto(site);
  await page.evaluate((state) => localStorage.setItem("quazar-auth", JSON.stringify({ state, version: 0 })), { token, user });
  await page.reload();
  await page.getByRole("button", { name: "Напомнить позже" }).click();
  await step("1-ready");

  // Приложение звонит — сайт отвечает и ждёт, пока оно положит трубку.
  // Кнопка покачивается, и обычный click ждал бы, пока она замрёт. А другие могла бы закрыть подсказка сайта.
  await page.getByLabel("Принять", { exact: true }).dispatchEvent("click", {}, { timeout: 120_000 });
  await talking();
  await page.locator('button[aria-label="Включить камеру"]:enabled').first().waitFor();
  await press("Включить камеру");
  await reach("видео от приложения", 15, "inbound-rtp", "video", "framesDecoded");
  await step("2-answered");
  const again = page.getByRole("button", { name: "Перезвонить" });
  await again.waitFor({ timeout: 60_000 });
  // Приложение успевает показать итог, а сайт свой ещё не убрал.
  await page.waitForTimeout(3_000);
  await again.dispatchEvent("click");

  // Сайт перезванивает и кладёт трубку сам.
  await step("3-calling");
  await talking();
  await page.locator('button[aria-label="Показать экран"]:enabled').first().waitFor();
  await press("Показать экран");
  await page.getByRole("dialog").getByRole("button", { name: "Выбрать источник и начать" }).click();
  await reach("показ экрана", 5, "outbound-rtp", "video", "framesEncoded");
  await step("4-screen");
  await page.waitForTimeout(6_000);
  await page.waitForTimeout(3_000);
  await page.getByLabel("Завершить", { exact: true }).first().dispatchEvent("click");
  await page.getByRole("button", { name: "Перезвонить" }).waitFor();
  await step("5-done");
  await page.getByRole("button", { name: "Закрыть" }).first().dispatchEvent("click").catch(() => {});

  // Комната: заходим первыми и ждём, пока придёт и заговорит приложение.
  await page.getByRole("button", { name: "Созвездие" }).first().click();
  await page.getByRole("button", { name: /^Переговорная/ }).first().dblclick();
  await page.getByLabel("Выйти из Комнаты", { exact: true }).first().waitFor();
  await reach("наш голос в Комнате", 50, "outbound-rtp", "audio", "packetsSent", true);
  await step("6-room");
  // В тишине эмулятора пакеты редкие.
  await reach("голос приложения в Комнате", 10, "inbound-rtp", "audio", "packetsReceived", true);
  await step("7-together");
  // На загруженной машине приложение соединяется дольше, чем мы успели бы подождать на глаз: говорим, пока его сценарий не закончится (emulator.sh).
  for (const until = Date.now() + 60_000; Date.now() < until && !existsSync(`${out}/heard`);) await page.waitForTimeout(200);
} catch (e) {
  await page.screenshot({ path: `${out}/failure.png` });
  console.error("Сайт не справился:", e.message);
  process.exitCode = 1;
} finally { await browser.close(); }
