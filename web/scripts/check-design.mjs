// Не пускает в интерфейс самодельные кнопки и цвета: всё новое берём из общих (components/ui/Button, переменные --qz-*).
// Старое посчитано в design-baseline.json: в каждом файле его может становиться меньше, но не больше.
//
//   npm run design             — проверить
//   npm run design -- --update — убавилось: записать новые числа (прибавить так нельзя)
//
// Без своего цвета или своей кнопки и правда не обойтись — в той же строке комментарий «своё: почему».
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = join(web, "scripts/design-baseline.json");

/** Здесь общие цвета и кнопки и живут. */
const HOME = ["src/styles/", "src/components/ui/"];
const ALLOWED = /своё:\s*\S/;
// rgba(var(--qz-…-rgb), 0.2) — это общий цвет с прозрачностью, он не считается.
const COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgb|hsl)a?\(\s*[\d.]/gi;
const BUTTON = /\.((?:[\w-]*(?:btn|button))|primary|secondary|danger|ghost)(?![\w-])/gi;

/** Убирает комментарии, но оставляет переводы строк: номера строк не сдвигаются. */
const bare = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));

/** Находки в одном файле: { kind, line, what }. */
export function scan(path, text) {
  const raw = text.split("\n");
  const found = [];
  const add = (kind, at, what) => {
    if (!ALLOWED.test(raw[at])) found.push({ kind, line: at + 1, what });
  };
  if (path.endsWith(".css")) {
    const seen = new Set();
    let line = 0;
    // Кусок до «{» — селектор, до «;» или «}» — свойство.
    for (const [part, body, end] of bare(text).matchAll(/([^{};]*)([{};]|$)/g)) {
      const at = (index) => line + part.slice(0, index).split("\n").length - 1;
      if (end !== "{") for (const one of body.matchAll(COLOR)) add("colors", at(one.index), one[0]);
      else for (const one of body.matchAll(BUTTON)) {
        if (seen.has(one[1])) continue;
        seen.add(one[1]);
        add("buttons", at(one.index), one[0]);
      }
      line += part.split("\n").length - 1;
    }
  } else {
    // В коде цвет — только целая строка в кавычках: «#общий» в тексте и ссылки «#раздел» не трогаем.
    raw.forEach((line, at) => {
      for (const [, color] of line.matchAll(/["'`](#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})|(?:rgb|hsl)a?\([\d.][^"'`]*\))["'`]/gi)) add("colors", at, color);
    });
  }
  return found;
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((one) => {
    const path = join(dir, one.name);
    if (one.isDirectory()) return one.name === "__tests__" ? [] : files(path);
    return /\.(css|tsx)$/.test(one.name) && !/\.test\./.test(one.name) ? [path] : [];
  });
}

const WORDS = { colors: "свои цвета", buttons: "свои кнопки" };
const HINTS = {
  colors: "возьмите переменную --qz-* из src/styles/theme.css",
  buttons: "возьмите <Button> из src/components/ui/Button.tsx",
};

function main() {
  const update = process.argv.includes("--update");
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : null;
  const now = {};
  const over = [];
  let less = 0;
  for (const path of files(join(web, "src")).sort()) {
    const name = relative(web, path).replaceAll("\\", "/");
    if (HOME.some((home) => name.startsWith(home))) continue;
    const found = scan(name, readFileSync(path, "utf8"));
    for (const kind of ["buttons", "colors"]) {
      const mine = found.filter((one) => one.kind === kind);
      const was = baseline ? (baseline[name]?.[kind] ?? 0) : mine.length;
      if (mine.length > was) over.push({ name, kind, was, mine });
      if (mine.length < was) less += was - mine.length;
      if (mine.length) (now[name] ??= {})[kind] = mine.length;
    }
  }
  for (const { name, kind, was, mine } of over) {
    console.error(`\n${name}: ${WORDS[kind]}, было ${was}, стало ${mine.length}. Что делать: ${HINTS[kind]}.`);
    for (const one of mine) console.error(`  ${name}:${one.line}  ${one.what}`);
    if (process.env.GITHUB_ACTIONS) console.log(`::error file=web/${name},line=${mine.at(-1).line},title=Дизайн::${WORDS[kind]}: было ${was}, стало ${mine.length}; ${HINTS[kind]}`);
  }
  if (over.length) {
    console.error("\nБез своего не обойтись — допишите в ту же строку комментарий /* своё: почему */. Файл переименован — перенесите его числа в scripts/design-baseline.json.");
    process.exit(1);
  }
  if (update || !baseline) writeFileSync(baselinePath, JSON.stringify(now, null, 2) + "\n");
  const total = (kind) => Object.values(now).reduce((sum, one) => sum + (one[kind] ?? 0), 0);
  console.log(`Новых самодельных кнопок и цветов нет. Старых осталось: кнопок ${total("buttons")}, цветов ${total("colors")}.`);
  if (less && !update) console.log(`Стало меньше на ${less}: npm run design -- --update закрепит это.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
