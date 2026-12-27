/** Страница плеера «Совместного просмотра»: открывает ролик со стороннего сайта и держит его на общей позиции. */
import { EMBEDS, readMessage, type Command, type News, type Provider } from "./players";
import { readWatchHash, type FromPlayer, type ToPlayer } from "./protocol";
import { Sync } from "./sync";

declare global {
  interface Window {
    /** Quazar Next: сюда отвечает страница… */
    QuazarWatch?: { postMessage: (json: string) => void };
    /** …а отсюда получает команды. */
    quazarWatch?: (message: ToPlayer) => void;
  }
}

const box = document.getElementById("player")!;
type Tail = FromPlayer extends infer M ? M extends FromPlayer ? Omit<M, "quazar"> : never : never;

function tell(message: Tail) {
  const out = { quazar: "watch", ...message };
  if (window.QuazarWatch) window.QuazarWatch.postMessage(JSON.stringify(out));
  // Встроить страницу может только Quazar (frame-ancestors), и личного в сообщениях нет.
  else if (window.parent !== window) window.parent.postMessage(out, "*");
}

interface Player { send: (command: Command) => void; engaged: () => boolean }

function openFile(ref: string, hear: (news: News) => void): Player | null {
  if (!/^https:\/\//i.test(ref)) return null;
  const el = document.createElement("video");
  el.controls = true;
  el.playsInline = true;
  el.preload = "metadata";
  let touched = -Infinity;
  const touch = () => { touched = performance.now(); };
  for (const type of ["pointerdown", "pointerup", "keydown"]) window.addEventListener(type, touch, true);
  el.addEventListener("loadedmetadata", () => hear({ ready: true, ...(Number.isFinite(el.duration) ? { duration: el.duration } : { live: true }) }));
  el.addEventListener("timeupdate", () => { if (!el.seeking) hear({ time: el.currentTime }); });
  el.addEventListener("seeked", () => hear({ time: el.currentTime }));
  el.addEventListener("playing", () => hear({ state: "playing", time: el.currentTime }));
  el.addEventListener("waiting", () => hear({ state: "buffering" }));
  el.addEventListener("pause", () => { if (!el.ended) hear({ state: "paused", time: el.currentTime }); });
  el.addEventListener("ended", () => hear({ state: "ended" }));
  el.addEventListener("error", () => hear({ ready: true, error: "Файл не открывается: его убрали, сайт не отдаёт его другим или браузер не знает такой формат. Лучше всего MP4 с H.264" }));
  el.src = ref;
  box.appendChild(el);
  return {
    send: (command) => {
      if (command.do === "play") void el.play().catch(() => {});
      else if (command.do === "pause") el.pause();
      else if (command.do === "seek") el.currentTime = command.time;
      else { el.volume = command.volume; el.muted = command.muted; }
    },
    engaged: () => performance.now() - touched < 3000,
  };
}

function openEmbed(provider: Exclude<Provider, "file">, ref: string, hear: (news: News) => void): Player | null {
  const embed = EMBEDS[provider];
  const src = embed.src(ref, location.origin);
  if (!src) return null;
  const frame = document.createElement("iframe");
  frame.allow = "autoplay; fullscreen; encrypted-media; picture-in-picture";
  frame.allowFullscreen = true;
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  frame.title = "Видео";
  const post = (messages: unknown[]) => { for (const message of messages) frame.contentWindow?.postMessage(message, "*"); };
  let answered = false;
  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || !embed.origins.includes(event.origin)) return;
    const news = readMessage(embed, event.data);
    if (!news) return;
    if (!answered) { answered = true; post(embed.subscribe); }
    hear(news);
  });
  frame.src = src;
  box.appendChild(frame);
  const greet = setInterval(() => { if (answered) clearInterval(greet); else post(embed.hello); }, 500);
  return {
    send: (command) => post(embed.command(command)),
    // Пока человек не нажал внутри плеера, фокус туда не попадает.
    engaged: () => document.hasFocus() && document.activeElement === frame,
  };
}

const asked = readWatchHash(location.hash);
let sync: Sync | null = null;
let sound: { volume: number; muted: boolean } = { volume: 0.65, muted: false };
let ready = false;
let playing = false;
const hear = (news: News) => {
  // Громкость до готовности плеер теряет.
  if (news.ready && !ready) { ready = true; player?.send({ do: "volume", ...sound }); }
  // Rutube и VK до начала показа громкость пропускают мимо ушей.
  if (news.state === "playing" && !playing) { playing = true; player?.send({ do: "volume", ...sound }); }
  sync?.hear(news);
};
const player = asked && (asked.provider === "file" ? openFile(asked.ref, hear) : openEmbed(asked.provider, asked.ref, hear));

if (player) {
  const engine = new Sync({
    now: () => Date.now(),
    send: player.send,
    engaged: player.engaged,
    user: (action) => tell({ type: "user", ...action }),
    ended: () => tell({ type: "ended" }),
    status: (status) => tell({ type: "status", ...status }),
  });
  sync = engine;
  setInterval(() => engine.tick(), 500);
  const listen = (message: ToPlayer) => {
    if (sound.volume !== message.volume || sound.muted !== message.muted) {
      sound = { volume: message.volume, muted: message.muted };
      if (ready) player.send({ do: "volume", ...sound });
    }
    engine.aim(message.target, message.can);
  };
  window.quazarWatch = listen;
  window.addEventListener("message", (event) => {
    if (window.parent !== window && event.source === window.parent && event.data?.quazar === "watch" && event.data.target) listen(event.data as ToPlayer);
  });
  tell({ type: "hello" });
} else tell({ type: "status", ready: true, title: null, duration: null, tap: false, silent: false, error: "Эта ссылка не открывается" });
