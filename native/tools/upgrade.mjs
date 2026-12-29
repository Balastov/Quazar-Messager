// Обновление поверх прежнего приложения, как у человека: в нём вошли и переписывались, пришло обновление — и всё на месте.
// Заодно проверяет сжатую сборку (proof): переписку, звонок, Комнату, обновление на следующую версию.
//   node native/tools/upgrade.mjs <прежнее.apk> <новое.apk> <следующее.apk> [папка для снимков]
// Нужны эмулятор, test_server.py на порту 8000, собранный сайт на порту 3000 (`npx vite preview`) и playwright (PLAYWRIGHT_FROM).
// Прежнее приложение открывает http://localhost:3000: по имени localhost WebView даёт сайту шифрование и без HTTPS.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
const { chromium, _android } = require("playwright-core");
const [oldApk, newApk, nextApk, out = "upgrade"] = process.argv.slice(2);
/** Без телефона: на месте прежнего приложения обычная вкладка. Проверяет только то, что делает сайт. */
const dry = process.env.DRY === "1";
const APP = "ru.quazarmsg.app", site = "http://localhost:3000", api = "http://127.0.0.1:8000/api";
const TOURS = ["main", "stars", "star", "star_work", "star_game", "settings", "agents"];
mkdirSync(out, { recursive: true });

const adb = (...args) => execFileSync(`${process.env.ANDROID_HOME}/platform-tools/adb`, args, { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
const shell = (...args) => adb("shell", ...args).toString();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (text) => console.log(`Обновление: ${text}`);
function snap(name) { try { writeFileSync(`${out}/${name}.png`, adb("exec-out", "screencap", "-p")); } catch {} }

/** Что на экране телефона: подписи и места. */
function screen() {
  let xml = "";
  try { xml = adb("exec-out", "uiautomator", "dump", "/dev/tty").toString(); } catch {}
  const plain = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const at = (name) => plain(node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? "");
    const [l, t, r, b] = at("bounds").match(/\d+/g)?.map(Number) ?? [0, 0, 0, 0];
    return { text: at("text"), label: at("content-desc"), id: at("resource-id"), kind: at("class"), x: (l + r) >> 1, y: (t + b) >> 1 };
  });
}
/** Ждём, пока на экране появится подходящее. */
async function see(what, test, seconds = 40) {
  const until = Date.now() + seconds * 1000;
  let now = [];
  do {
    now = screen();
    const found = now.find(typeof test === "string" ? (n) => n.text.includes(test) || n.label.includes(test) : test);
    if (found) return found;
    await sleep(500);
  } while (Date.now() < until);
  throw new Error(`не дождались: ${what}. На экране: ${now.flatMap((n) => [n.text, n.label]).filter(Boolean).join(" | ").slice(0, 1500)}`);
}
const touch = ({ x, y }) => shell("input", "tap", x, y);
async function tap(what, test = what, seconds) { touch(await see(what, test, seconds)); await sleep(500); }

const post = async (path, token, body, method = "POST") => {
  const r = await fetch(api + path, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.status === 204 ? null : r.json();
};
async function signIn(phone) {
  const { access_token: token } = await post("/auth/login", null, { phone, password: "quazar-test-1" });
  for (const tour of TOURS) await post(`/users/me/tutorials/${tour}`, token, { state: "dismissed" }, "PUT");
  return { token, user: await post("/users/me", token, undefined, "GET") };
}
/** Войти на сайте: в прежнем приложении это тот же сайт. */
async function enter(page, who) {
  page.setDefaultTimeout(40_000);
  await page.evaluate((state) => localStorage.setItem("quazar-auth", JSON.stringify({ state, version: 0 })), who);
  await page.reload();
  const later = page.getByRole("button", { name: "Напомнить позже" });
  await later.waitFor({ timeout: 15_000 }).then(() => later.click(), () => {});
}
const write = async (page, text) => { const field = page.locator('textarea[aria-label="Сообщение"]:visible').last(); await field.fill(text); await page.locator('button[aria-label="Отправить"]:visible').last().dispatchEvent("click"); };
const open = (page, name) => page.getByText(name, { exact: true }).first().dispatchEvent("click");
const reads = (page, text) => page.locator(`text="${text}" >> visible=true`).first().waitFor();

/** Объявить на сайте версию: ту же ленту читает и прежнее приложение, и новое. */
function publish(apk, version) {
  const [a, b, c] = version.split(".").map(Number), folder = new URL("../../web/dist/desktop-updates/android/", import.meta.url).pathname;
  mkdirSync(folder, { recursive: true });
  copyFileSync(apk, `${folder}Quazar-${version}-android.apk`);
  writeFileSync(`${folder}latest.json`, JSON.stringify({
    version, versionCode: a * 10000 + b * 100 + c, url: `${site}/desktop-updates/android/Quazar-${version}-android.apk`, sha256: createHash("sha256").update(readFileSync(apk)).digest("hex"),
  }));
}
const installed = () => shell("dumpsys", "package", APP).match(/versionName=(\S+)/)?.[1];
/** Системное окно «Обновить приложение?». */
async function confirm(version) {
  await tap("системное окно установки", (n) => n.id === "android:id/button1", 90);
  for (let i = 0; i < 90 && installed() !== version; i++) await sleep(1000);
  if (installed() !== version) throw new Error(`стоит ${installed()}, а не ${version}`);
  // «Приложение установлено: Готово, Открыть» иначе осталось бы поверх него.
  await tap("итог установки", (n) => /^(Done|Готово)$/i.test(n.text));
  say(`стоит ${version}`);
}
const launch = () => shell("am", "start", "-W", "-n", `${APP}/${APP}.MainActivity`);

const browser = await chromium.launch({
  ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  args: ["--host-resolver-rules=MAP 10.0.2.2 127.0.0.1", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const tab = async () => { const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 1200, height: 800 }, locale: "ru-RU" })).newPage(); await page.goto(site); return page; };
let bob;
try {
  const alice = await signIn("+79990000001"), boris = await signIn("+79990000002");
  let phone, webview;
  if (dry) phone = await tab();
  else {
    shell("pm", "list", "packages", APP).includes(`${APP}\n`) && adb("uninstall", APP);
    adb("reverse", "tcp:3000", "tcp:3000");
    adb("install", "-g", oldApk);
    // Человек один раз разрешает это сам, в настройках.
    shell("appops", "set", APP, "REQUEST_INSTALL_PACKAGES", "allow");
    launch();
    const [device] = await _android.devices();
    webview = await device.webView({ pkg: APP }, { timeout: 60_000 });
    phone = await webview.page();
  }
  await enter(phone, alice);
  bob = await tab();
  await enter(bob, boris);
  // Ключ шифрования у каждого появляется при первом входе.
  for (const who of [alice, boris]) for (let i = 0; ; i++) {
    if ((await post(`/users/${who.user.id}/key`, who.token, undefined, "GET")).public_key) break;
    if (i > 40) throw new Error("сайт не создал ключ");
    await sleep(500);
  }
  await bob.getByPlaceholder("Ник, имя или телефон").fill("alice");
  await open(bob, "Алиса Волкова");
  await write(bob, "Это написано до обновления");
  await open(phone, "Борис Громов");
  await reads(phone, "Это написано до обновления");
  await write(phone, "И ответ тоже");
  await reads(bob, "И ответ тоже");
  say("в прежнем приложении вошли и переписываемся");
  await bob.screenshot({ path: `${out}/1-site.png` });

  if (!dry) {
    snap("1-old");
    publish(newApk, "4.0.0");
    await phone.reload();
    await phone.getByRole("button", { name: "Обновить", exact: true }).dispatchEvent("click");
    await confirm("4.0.0");

    // Значок на рабочем столе ведёт на экран с прежним именем: открываем именно его.
    launch();
    await see("вошли сами", "Борис Громов", 60);
    snap("2-new");
    await tap("чат", "Борис Громов");
    await see("прежняя переписка читается", "Это написано до обновления");
    await see("и своя тоже", "И ответ тоже");
    await tap("поле сообщения", (n) => n.kind === "android.widget.EditText");
    shell("input", "text", "after-update");
    await tap("Отправить");
    await reads(bob, "after-update");
    await write(bob, "Вижу новое");
    await see("ответ в новом приложении", "Вижу новое");
    snap("3-chat");
    say("переписка продолжается");

    // Звонок: в сжатой сборке WebRTC на месте.
    await bob.getByTitle("Аудиозвонок").first().dispatchEvent("click");
    await tap("Принять", (n) => n.text === "Принять" || n.label === "Принять", 60);
    await see("разговор идёт", (n) => /^\d\d?:\d\d$/.test(n.text), 60);
    await bob.getByLabel("Завершить", { exact: true }).first().waitFor();
    await sleep(5000);
    snap("4-call");
    await bob.getByLabel("Завершить", { exact: true }).first().dispatchEvent("click");
    await see("итог звонка", "Перезвонить", 60);
    await tap("Закрыть");
    say("поговорили");

    // Комната: LiveKit.
    await tap("Назад");
    await tap("Созвездие");
    await tap("Переговорная");
    await tap("Войти в Комнату");
    await see("голос в Комнате", (n) => /вас слышно|говорите/.test(n.text + n.label), 60);
    snap("5-room");
    say("в Комнате слышно");

    // Перезапуск: хранилище прежнего теперь стёрто, вход остался.
    shell("am", "force-stop", APP);
    launch();
    await see("вход после перезапуска", "Борис Громов", 60);

    // Следующая версия приходит уже новому приложению. Окно закрывает собой чаты, поэтому вход проверили до него.
    publish(nextApk, "4.0.1");
    shell("am", "force-stop", APP);
    launch();
    await see("новая версия", "Вышла новая версия", 60);
    snap("6-update");
    await tap("Обновить");
    await confirm("4.0.1");
    launch();
    await see("вход после второго обновления", "Борис Громов", 60);
    snap("7-next");
  }
  say("всё на месте");
} catch (e) {
  if (!dry) { snap("failure"); console.error("На телефоне:", screen().flatMap((n) => [n.text, n.label]).filter(Boolean).join(" | ").slice(0, 1500)); }
  await bob?.screenshot({ path: `${out}/failure-site.png` }).catch(() => {});
  console.error("Обновление не прошло:", e.message);
  process.exitCode = 1;
} finally { await browser.close(); process.exit(); }
