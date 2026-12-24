// Сайт в настоящем Chrome на другом конце провода: отвечает приложению, договаривает и перезванивает сам.
//   node native/tools/site_call.mjs [папка для снимков]
// Нужны test_server.py на порту 8000, собранный сайт (`npx vite build && npx vite preview --port 3000` в web/) и playwright. Пару ему составляет
// JourneyTest.callsWithTheSite на эмуляторе. Вместо микрофона Chrome подаёт писк — его приложение и должно услышать.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
const { chromium } = require("playwright-core");
const TOURS = ["main", "stars", "star", "star_work", "star_game", "settings", "agents"];
const site = "http://localhost:3000", out = process.argv[2] ?? "site-call";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: "ru-RU", timezoneId: "Europe/Moscow" })).newPage();
page.setDefaultTimeout(30_000);
page.on("console", (m) => { if (m.type() === "error") console.log("Сайт:", m.text().slice(0, 300)); });
await page.addInitScript(() => {
  const Real = window.RTCPeerConnection;
  window.links = [];
  window.RTCPeerConnection = class extends Real { constructor(...a) { super(...a); window.links.push(this); } };
});

const step = async (name) => { console.log(`Сайт: ${name}`); await page.screenshot({ path: `${out}/${name}.png` }); };
/** Сколько звуковых пакетов дошло от приложения в последнем разговоре. */
const heard = () => page.evaluate(async () => {
  let packets = 0;
  for (const s of (await window.links.at(-1)?.getStats() ?? new Map()).values()) if (s.type === "inbound-rtp" && s.kind === "audio") packets += s.packetsReceived;
  return packets;
});
async function talking() {
  await page.getByLabel("Завершить", { exact: true }).first().waitFor();
  const until = Date.now() + 30_000;
  while ((await heard()) < 50) {
    if (Date.now() > until) throw new Error(`от приложения дошло только ${await heard()} пакетов`);
    await page.waitForTimeout(200);
  }
}

try {
  const login = await fetch("http://127.0.0.1:8000/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "+79990000003", password: "quazar-test-1" }),
  });
  const { access_token: token } = await login.json();
  const user = await (await fetch("http://127.0.0.1:8000/api/users/me", { headers: { Authorization: `Bearer ${token}` } })).json();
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
  await step("2-answered");
  const again = page.getByRole("button", { name: "Перезвонить" });
  await again.waitFor({ timeout: 60_000 });
  // Приложение успевает показать итог, а сайт свой ещё не убрал.
  await page.waitForTimeout(3_000);
  await again.dispatchEvent("click");

  // Сайт перезванивает и кладёт трубку сам.
  await step("3-calling");
  await talking();
  await step("4-talking");
  await page.waitForTimeout(3_000);
  await page.getByLabel("Завершить", { exact: true }).first().dispatchEvent("click");
  await page.getByRole("button", { name: "Перезвонить" }).waitFor();
  await step("5-done");
} catch (e) {
  await page.screenshot({ path: `${out}/failure.png` });
  console.error("Сайт не справился:", e.message);
  process.exitCode = 1;
} finally { await browser.close(); }
