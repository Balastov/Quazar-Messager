/**
 * «Играет в …» (приложение для компьютера, с 2.23.0). Приложение само смотрит запущенные программы
 * и присылает только название найденной игры; отсюда оно уходит на сервер (событие game), если
 * человек разрешил. Пока не решил — при первой найденной игре спрашиваем (GamePrompt).
 * «Не показывать» выключает и само определение. Настройка — на этом компьютере, по аккаунту.
 */
import { create } from "zustand";
import { http } from "../api/client";
import { useAuthStore } from "../store/auth";
import type { GameActivity } from "../utils/presence";
import { socket } from "../ws/socket";
import { desktop, type DesktopBridge } from "./desktop";

export type GameShare = "ask" | "on" | "off";
/** Игра, добавленная вручную: имя файла программы и как её называть. */
export interface CustomGame {
  exe: string;
  name: string;
}
export interface KnownGame {
  name: string;
  exe: string[];
}

interface GamesState {
  share: GameShare;
  custom: CustomGame[];
  /** Что нашло приложение сейчас (даже если не показываем). */
  current: GameActivity | null;
  /** Спросить «Показывать?» про эту игру. */
  prompt: string | null;
}

export const MAX_CUSTOM_GAMES = 50;
const key = (userId: string) => `quazar-games:${userId}`;

export const useGamesStore = create<GamesState>(() => ({ share: "ask", custom: [], current: null, prompt: null }));

export function gamesSupported(bridge: DesktopBridge | undefined = desktop()): boolean {
  return !!bridge?.setGames && !!bridge.onGame;
}

export function loadGamePrefs(userId: string | null | undefined): { share: GameShare; custom: CustomGame[] } {
  const empty = { share: "ask" as GameShare, custom: [] };
  if (!userId) return empty;
  try {
    const raw = JSON.parse(localStorage.getItem(key(userId)) ?? "null");
    const share: GameShare = raw?.share === "on" || raw?.share === "off" ? raw.share : "ask";
    const custom = Array.isArray(raw?.custom)
      ? raw.custom
        .filter((g: unknown): g is CustomGame =>
          !!g && typeof (g as CustomGame).exe === "string" && typeof (g as CustomGame).name === "string")
        .slice(0, MAX_CUSTOM_GAMES)
      : [];
    return { share, custom };
  } catch {
    return empty;
  }
}

function savePrefs() {
  const userId = useAuthStore.getState().user?.id;
  if (!userId) return;
  const { share, custom } = useGamesStore.getState();
  localStorage.setItem(key(userId), JSON.stringify({ share, custom }));
}

export function setGameShare(share: GameShare) {
  useGamesStore.setState({ share, prompt: null });
  savePrefs();
}

export function addCustomGame(game: CustomGame) {
  const exe = game.exe.trim();
  const name = game.name.replace(/\s+/g, " ").trim().slice(0, 100);
  if (!exe || !name) return;
  useGamesStore.setState((st) => ({
    custom: [{ exe, name }, ...st.custom.filter((g) => g.exe.toLowerCase() !== exe.toLowerCase())].slice(0, MAX_CUSTOM_GAMES),
  }));
  savePrefs();
}

export function removeCustomGame(exe: string) {
  useGamesStore.setState((st) => ({ custom: st.custom.filter((g) => g.exe !== exe) }));
  savePrefs();
}

/** Что отправить серверу: игру — только если показ включён. */
export function gameEvent(share: GameShare, current: GameActivity | null) {
  const game = share === "on" ? current : null;
  return { type: "game", name: game?.name ?? null, since: game?.since ?? null };
}

export function startGames(bridge: DesktopBridge): void {
  if (!gamesSupported(bridge)) return;
  let known: KnownGame[] = [];
  let userId: string | null = null;
  let sent = "";

  const report = (force = false) => {
    const { share, current } = useGamesStore.getState();
    const event = gameEvent(share, userId ? current : null);
    const text = JSON.stringify(event);
    if (!force && text === sent) return;
    sent = text;
    socket.send(event);
  };
  const configure = () => {
    const { share, custom } = useGamesStore.getState();
    bridge.setGames!({ enabled: !!userId && share !== "off", known, custom: custom.map((g) => ({ name: g.name, exe: [g.exe] })) });
  };
  const signedIn = (id: string | null) => {
    userId = id;
    const prefs = loadGamePrefs(id);
    useGamesStore.setState({ ...prefs, current: null, prompt: null });
    sent = "";
    configure();
  };

  bridge.onGame!((value) => {
    const current = value && typeof value.name === "string" && value.name ? value : null;
    const { share, prompt } = useGamesStore.getState();
    useGamesStore.setState({ current, prompt: current && share === "ask" && !prompt ? current.name : prompt });
  });
  useGamesStore.subscribe((state, before) => {
    if (state.share !== before.share || state.custom !== before.custom) configure();
    if (state.share !== before.share || state.current !== before.current) report();
  });
  // Новое соединение не знает, во что играю: игра живёт на соединении.
  socket.onStatus((open) => { if (open) report(true); });
  useAuthStore.subscribe((state, before) => {
    if (state.user?.id !== before.user?.id) signedIn(state.user?.id ?? null);
  });
  signedIn(useAuthStore.getState().user?.id ?? null);
  void http.get<KnownGame[]>("/games/known").then((r) => {
    if (Array.isArray(r.data)) { known = r.data; configure(); }
  }).catch(() => {});
}
