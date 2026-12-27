/** Плееры чужих сайтов: адрес встраивания, команды и разбор ответов. Все говорят через postMessage,
 * поэтому чужие скрипты на страницу Quazar не попадают. */

export type Provider = "youtube" | "rutube" | "vk" | "vimeo" | "file";
export type PlayState = "playing" | "paused" | "buffering" | "ended";
export type Command = { do: "play" } | { do: "pause" } | { do: "seek"; time: number } | { do: "volume"; volume: number; muted: boolean };

/** Что стало известно от плеера. */
export interface News {
  ready?: boolean;
  state?: PlayState;
  time?: number;
  duration?: number;
  title?: string;
  /** Идёт реклама: позиция ролика стоит, команды ждут. */
  ad?: boolean;
  /** Прямой эфир: перематывать к общей позиции нельзя. */
  live?: boolean;
  error?: string;
}

export interface Embed {
  origins: string[];
  src: (ref: string, origin: string) => string | null;
  /** Повторяем, пока плеер не отзовётся. */
  hello: unknown[];
  /** Один раз, как только отозвался. */
  subscribe: unknown[];
  command: (command: Command) => unknown[];
  read: (data: Record<string, unknown>) => News | null;
}

const NOT_FOUND = "Ролик удалён или закрыт для просмотра";
const NOT_EMBEDDED = "Владелец ролика разрешает смотреть его только на самом сайте";
const BROKEN = "Плеер сайта не смог открыть этот ролик";

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? value as Record<string, unknown> : {});
/** Убирает поля без значения, чтобы они не затирали уже известное. */
const news = (value: News): News => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));

const youtubeCall = (func: string, args: unknown[] = []) => JSON.stringify({ event: "command", func, args });
const YOUTUBE_STATES: Record<number, PlayState> = { 0: "ended", 1: "playing", 2: "paused", 3: "buffering" };

const youtube: Embed = {
  origins: ["https://www.youtube.com"],
  src: (ref, origin) => /^[\w-]{11}$/.test(ref)
    ? `https://www.youtube.com/embed/${ref}?enablejsapi=1&playsinline=1&rel=0&origin=${encodeURIComponent(origin)}` : null,
  hello: [JSON.stringify({ event: "listening", id: "quazar", channel: "widget" })],
  subscribe: [youtubeCall("addEventListener", ["onStateChange"]), youtubeCall("addEventListener", ["onError"])],
  command: (c) => c.do === "play" ? [youtubeCall("playVideo")] : c.do === "pause" ? [youtubeCall("pauseVideo")]
    : c.do === "seek" ? [youtubeCall("seekTo", [c.time, true])]
      : [youtubeCall("setVolume", [Math.round(c.volume * 100)]), youtubeCall(c.muted ? "mute" : "unMute")],
  read: (data) => {
    if (data.event === "onReady") return { ready: true };
    if (data.event === "onStateChange") return news({ ready: true, state: YOUTUBE_STATES[Number(data.info)] });
    if (data.event === "onError") {
      const code = Number(data.info);
      return { ready: true, error: code === 100 ? NOT_FOUND : code === 101 || code === 150 ? NOT_EMBEDDED : BROKEN };
    }
    if (data.event !== "infoDelivery" && data.event !== "initialDelivery") return null;
    const info = record(data.info), video = record(info.videoData);
    return news({
      ready: true, time: num(info.currentTime), duration: num(info.duration) || undefined, state: YOUTUBE_STATES[Number(info.playerState)],
      title: typeof video.title === "string" && video.title ? video.title : undefined, live: video.isLive === true ? true : undefined,
    });
  },
};

const rutubeCall = (name: string, data: unknown = {}) => JSON.stringify({ type: `player:${name}`, data });
const RUTUBE_STATES: Record<string, PlayState> = {
  playing: "playing", pause: "paused", paused: "paused", buffering: "buffering", seeking: "buffering", completed: "ended",
};

const rutube: Embed = {
  origins: ["https://rutube.ru"],
  src: (ref) => {
    const found = /^([0-9a-f]{32})(?::([\w-]+))?$/.exec(ref);
    return found ? `https://rutube.ru/play/embed/${found[1]}/${found[2] ? `?p=${found[2]}` : ""}` : null;
  },
  hello: [],
  subscribe: [],
  command: (c) => c.do === "play" ? [rutubeCall("play")] : c.do === "pause" ? [rutubeCall("pause")]
    : c.do === "seek" ? [rutubeCall("setCurrentTime", { time: c.time })]
      : [rutubeCall("setVolume", { volume: c.volume }), rutubeCall(c.muted ? "mute" : "unMute")],
  read: (message) => {
    const data = record(message.data);
    switch (message.type) {
      case "player:ready": return { ready: true };
      case "player:changeState":
        if (data.state === "advert") return { ready: true, ad: true };
        // После перемотки приходит только seeked: отдельного playing за ним нет.
        if (data.state === "seeked") return { ready: true, state: data.isPlaying ? "playing" : "paused" };
        return news({ ready: true, state: RUTUBE_STATES[String(data.state)], ad: data.state === "playing" ? false : undefined });
      case "player:currentTime": return news({ ready: true, time: num(data.time), duration: num(data.duration) || undefined });
      case "player:playOptionsLoaded": {
        const about = record(data.playOptions);
        return typeof about.title === "string" && about.title ? { title: about.title } : null;
      }
      case "player:durationChange": return news({ duration: num(data.duration) || undefined });
      case "player:playComplete": return { state: "ended" };
      case "player:adStart": return { ad: true };
      case "player:error": return { error: BROKEN };
      default: return null;
    }
  },
};

const VK_STATES: Record<string, PlayState> = { playing: "playing", paused: "paused", ended: "ended" };

const vk: Embed = {
  origins: ["https://vkvideo.ru", "https://vk.com", "https://vk.ru"],
  src: (ref) => {
    const found = /^(-?\d+)_(\d+)(?::([0-9a-f]+))?$/.exec(ref);
    return found ? `https://vkvideo.ru/video_ext.php?oid=${found[1]}&id=${found[2]}${found[3] ? `&hash=${found[3]}` : ""}&js_api=1` : null;
  },
  hello: [{ method: "init" }],
  subscribe: [],
  command: (c) => c.do === "seek" ? [{ method: "seek", time: c.time }] : c.do === "volume"
    ? [{ method: "set_volume", volume: c.volume }, { method: c.muted ? "mute" : "unmute" }] : [{ method: c.do }],
  read: (data) => {
    if (typeof data.event !== "string") return null;
    const known = { time: num(data.time), duration: num(data.duration) || undefined };
    switch (data.event) {
      case "inited": case "timeupdate": case "seeked": return news({ ready: true, ...known, state: VK_STATES[String(data.state)] });
      case "started": case "resumed": return news({ ready: true, ...known, state: "playing" });
      case "paused": return news({ ...known, state: "paused" });
      case "ended": return news({ ...known, state: "ended" });
      case "adStarted": return { ready: true, ad: true };
      case "adCompleted": return { ad: false };
      case "error": return { ready: true, error: BROKEN };
      default: return null;
    }
  },
};

const VIMEO_EVENTS = ["play", "playing", "pause", "ended", "timeupdate", "bufferstart", "bufferend", "seeked", "error"];

const vimeo: Embed = {
  origins: ["https://player.vimeo.com"],
  src: (ref) => {
    const found = /^(\d+)(?::([0-9a-f]+))?$/.exec(ref);
    return found ? `https://player.vimeo.com/video/${found[1]}?playsinline=1${found[2] ? `&h=${found[2]}` : ""}` : null;
  },
  hello: [{ method: "ping" }],
  subscribe: [...VIMEO_EVENTS.map((value) => ({ method: "addEventListener", value })), { method: "getDuration" }, { method: "getVideoTitle" }],
  command: (c) => c.do === "seek" ? [{ method: "setCurrentTime", value: c.time }] : c.do === "volume"
    ? [{ method: "setVolume", value: c.volume }, { method: "setMuted", value: c.muted }] : [{ method: c.do }],
  read: (message) => {
    if (message.method === "ping") return { ready: true };
    if (message.method === "getDuration") return news({ duration: num(message.value) || undefined });
    if (message.method === "getVideoTitle") return typeof message.value === "string" ? { title: message.value } : null;
    const data = record(message.data);
    const known = { time: num(data.seconds), duration: num(data.duration) || undefined };
    switch (message.event) {
      case "ready": return { ready: true };
      case "timeupdate": case "seeked": return news(known);
      case "play": case "playing": case "bufferend": return news({ ...known, state: message.event === "bufferend" ? undefined : "playing" });
      case "pause": return news({ ...known, state: "paused" });
      case "ended": return news({ ...known, state: "ended" });
      case "bufferstart": return { state: "buffering" };
      // Ошибка отдельной команды (например, браузер не дал включить звук) — не поломка ролика.
      case "error": return data.method ? null : { ready: true, error: BROKEN };
      default: return null;
    }
  },
};

export const EMBEDS: Record<Exclude<Provider, "file">, Embed> = { youtube, rutube, vk, vimeo };

/** Сообщения приходят и строкой JSON, и объектом. */
export function readMessage(embed: Embed, raw: unknown): News | null {
  let data = raw;
  if (typeof raw === "string") {
    try { data = JSON.parse(raw); } catch { return null; }
  }
  return data && typeof data === "object" ? embed.read(data as Record<string, unknown>) : null;
}
