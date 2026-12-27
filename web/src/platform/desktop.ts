export interface DesktopUpdate {
  status: "idle" | "checking" | "available" | "downloading" | "downloaded" | "up-to-date" | "error" | "disabled";
  currentVersion: string; version?: string; progress?: number; message?: string; manual: boolean; requested?: boolean;
}
export interface DesktopNavigation {
  kind?: string; chatId?: string; starId?: string; channelId?: string; callId?: string; messageId?: string; threadId?: string;
  door?: string; knockId?: string; lobbyChannelId?: string; action?: string;
}
export interface DesktopBridge {
  platform: string; version: string; serverOrigin: string;
  updateState(): Promise<DesktopUpdate>;
  checkForUpdates(): Promise<DesktopUpdate>;
  installUpdate(): Promise<{ ok: boolean; reason?: string }>;
  onUpdate(callback: (state: DesktopUpdate) => void): () => void;
  setSessionBusy(busy: boolean): void;
  /** Оверлей поверх окон (с 2.11.0): снимок комнаты или null. */
  setOverlay?(state: import("./overlay").OverlayState | null): void;
  /** Показ экрана в отдельном окне (с 4.1.0): «full» — на весь экран и обратно, «move» — на другой монитор. */
  screenWindow?(action: "full" | "move"): void;
  /** Состояние окна показа; null — закрыто (с 4.1.0). */
  onScreenWindow?(callback: (state: { full: boolean; displays: number } | null) => void): () => void;
  /** Число непрочитанных на значке приложения; icon — кружок для панели задач Windows (с 2.17.0). */
  setBadge?(value: { count: number; icon: string | null }): void;
  /** Клавишу микрофона или звука нажали в другой программе (с 2.11.0): «mic» / «deafen». */
  onHotkey?(callback: (action: string) => void): () => void;
  /** Мониторы для оверлея (с 2.12.0). */
  listDisplays?(): Promise<{ id: number; name: string; primary: boolean }[]>;
  /** Какие из клавиш («mic», «deafen») заняты другой программой (с 2.12.0). */
  onOverlayKeys?(callback: (taken: string[]) => void): () => void;
  /** «Переместить»: оверлей виден и перетаскивается, пока не нажмут «Готово» (с 2.12.0). */
  placeOverlay?(on: boolean): void;
  /** Нажали кнопку во всплывашке оверлея: { toast, action } (с 2.12.0). */
  onOverlayAction?(callback: (value: unknown) => void): () => void;
  /** Оверлей перетащили: { display, x, y } (с 2.12.0). */
  onOverlayMoved?(callback: (value: unknown) => void): () => void;
  /** Перестановка началась или закончилась (с 2.12.0). */
  onOverlayPlacing?(callback: (on: boolean) => void): () => void;
  showNotification(options: { title: string; body: string; tag: string; silent: boolean; data: DesktopNavigation }): Promise<boolean>;
  clearNotifications(): void;
  closeNotification(tag: string): void;
  onNavigate(callback: (route: DesktopNavigation) => void): () => void;
  openAuth(url: string): Promise<void>;
  takeAuthReturn(): Promise<string | null>;
  onAuthReturn(callback: (fragment: string) => void): () => void;
  /** Ссылка с сайта «Открыть в приложении» (с 2.19.0). */
  takeOpenLink?(): Promise<string | null>;
  onOpenLink?(callback: (path: string) => void): () => void;
  /** Во что играю (с 2.23.0): включить определение и дать списки игр. */
  setGames?(config: { enabled: boolean; known: { name: string; exe: string[] }[]; custom: { name: string; exe: string[] }[] }): void;
  /** Найденная игра или null. */
  onGame?(callback: (game: { name: string; since: string } | null) => void): () => void;
  /** Программы с окнами — для «Добавить игру». */
  listPrograms?(): Promise<{ exe: string; title: string }[]>;
}
declare global { interface Window { quazarDesktop?: DesktopBridge } }
export function desktop(): DesktopBridge | undefined { return window.quazarDesktop; }
export function publicOrigin(): string { return desktop()?.serverOrigin ?? window.location.origin; }
