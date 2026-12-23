import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MonitorDown, Smartphone, X } from "lucide-react";
import { desktop } from "../platform/desktop";
import { androidShell, inAndroidApp } from "../platform/android";
import { inIosApp } from "../platform/ios";
import { ANDROID_NEXT_URL, ANDROID_OFFER_DELAY, ANDROID_PROMPT_KEY, androidApkUrl, androidPreference, BUILT_IN_DOWNLOADS,
  DOWNLOAD_OFFER_DELAY, publishedDownloads, type DesktopInstallers, type Downloads, DOWNLOAD_PROMPT_KEY, detectDownloadOS, downloadPreference, parseDownloadPreference,
  type AndroidAnswer, type DownloadAnswer, type DownloadOS, type DownloadPreference } from "../platform/desktopDownloads";
import { useAuthStore } from "../store/auth";
import { useUiStore } from "../store/ui";
import { useCallStore } from "../store/call";
import { useVoiceStore } from "../store/voice";
import Dialog from "./constellation/Dialog";
import { DesktopDownloadContext } from "./DesktopDownloadContext";
import s from "./DesktopDownload.module.css";

// Повторная проверка сервера обновлений, когда вкладку открыли снова (новые сборки — без выкладки сайта).
export const DOWNLOADS_RECHECK_MS = 30 * 60_000;

/** Ссылки на скачивание с сервера обновлений; пока он не ответил или если недоступен — встроенные. */
export function usePublishedDownloads(enabled: boolean): Downloads {
  const [downloads, setDownloads] = useState(BUILT_IN_DOWNLOADS);
  useEffect(() => {
    if (!enabled) return;
    let active = true, checkedAt = -Infinity;
    let controller: AbortController | undefined;
    const check = () => {
      if (document.visibilityState !== "visible" || Date.now() - checkedAt < DOWNLOADS_RECHECK_MS) return;
      checkedAt = Date.now(); controller?.abort(); controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 15_000);
      publishedDownloads(controller.signal).then(value => { if (active) setDownloads(value); },
        () => { /* Остаются прежние ссылки. */ }).finally(() => clearTimeout(timeout));
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => { active = false; controller?.abort(); document.removeEventListener("visibilitychange", check); };
  }, [enabled]);
  return downloads;
}

/** Человек выбирает: новое приложение (Quazar Next) или обычное. */
type AndroidApp = "next" | "usual";
type Mode = { kind: "offer" | "choose" | "android"; automatic: boolean; started?: boolean; app?: AndroidApp } | null;

export function DesktopDownloads({ children }: { children: ReactNode }) {
  const token = useAuthStore(st => st.token);
  const call = useCallStore(st => st.phase);
  const voice = useVoiceStore(st => st.status);
  // Внутри приложения (для ПК или Android) скачивать уже нечего.
  const insideDesktop = !!desktop() || !!androidShell() || inAndroidApp() || inIosApp();
  const [os] = useState(() => detectDownloadOS(navigator));
  const published = usePublishedDownloads(!insideDesktop);
  const installers = published.installers, androidVersion = published.android?.version ?? null;
  const [mode, setMode] = useState<Mode>(null);
  const [never, setNever] = useState(false);
  const fallback = useRef<DownloadPreference | null>(null);
  const busy = (call !== "idle" && call !== "ended") || voice !== "idle";
  const read = useCallback(() => {
    try { return parseDownloadPreference(localStorage.getItem(DOWNLOAD_PROMPT_KEY)) ?? fallback.current; }
    catch { return fallback.current; }
  }, []);
  const answer = useCallback((value: DownloadAnswer) => {
    const preference = downloadPreference(value, never);
    fallback.current = preference;
    try { localStorage.setItem(DOWNLOAD_PROMPT_KEY, JSON.stringify(preference)); } catch { /* Запоминаем до закрытия страницы. */ }
    setMode(null); setNever(false);
  }, [never]);

  useEffect(() => {
    if (insideDesktop || (os !== "windows" && os !== "mac") || !token || busy || mode) return;
    const readyAt = Date.now() + DOWNLOAD_OFFER_DELAY;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (delay: number) => { clearTimeout(timer); timer = setTimeout(check, delay); };
    const check = () => {
      const preference = read();
      if (preference?.never) return;
      if (preference && preference.nextAt > Date.now()) { schedule(Math.min(preference.nextAt - Date.now(), 30 * 60_000)); return; }
      const typing = document.activeElement?.closest("input, textarea, select, [contenteditable='true']");
      if (Date.now() < readyAt || document.visibilityState !== "visible" || !document.hasFocus() || typing ||
          /^\/(auth|guest)(\/|$)/.test(window.location.pathname) || document.querySelector('[role="dialog"], [aria-modal="true"], [data-notify-prompt]')) {
        schedule(Math.max(15_000, readyAt - Date.now())); return;
      }
      setNever(false); setMode({ kind: "offer", automatic: true });
    };
    const refresh = () => schedule(Math.max(1000, readyAt - Date.now()));
    schedule(DOWNLOAD_OFFER_DELAY);
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearTimeout(timer); window.removeEventListener("focus", refresh); window.removeEventListener("storage", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [insideDesktop, os, token, busy, mode, read]);

  // Android: предлагаем приложение при открытии сайта или PWA (и при возвращении в свёрнутую вкладку).
  const androidFallback = useRef<DownloadPreference | null>(null);
  // Когда открыли сайт или вернулись в него: только это — «открытие» (не конец звонка и не смена экрана).
  const openedAt = useRef(Date.now());
  const readAndroid = useCallback(() => {
    try { return parseDownloadPreference(localStorage.getItem(ANDROID_PROMPT_KEY)) ?? androidFallback.current; }
    catch { return androidFallback.current; }
  }, []);
  const answerAndroid = useCallback((value: AndroidAnswer, app?: AndroidApp) => {
    const preference = androidPreference(value, never);
    androidFallback.current = preference;
    try { localStorage.setItem(ANDROID_PROMPT_KEY, JSON.stringify(preference)); } catch { /* Запоминаем до закрытия страницы. */ }
    setNever(false);
    setMode(value === "download" ? { kind: "choose", automatic: true, started: true, app } : null);
  }, [never]);
  useEffect(() => {
    if (insideDesktop || os !== "android" || !androidVersion || !token || busy || mode) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const preference = readAndroid();
      // «Не сейчас» — до следующего открытия после 48 часов; середина сеанса открытием не считается.
      if (preference?.never || (preference && preference.nextAt > openedAt.current)) return;
      const typing = document.activeElement?.closest("input, textarea, select, [contenteditable='true']");
      // Только на списке чатов: в переписке, Звезде или Комнате окно мешает работе — подождём, пока человек выйдет.
      const ui = useUiStore.getState();
      const busyScreen = ui.tab !== "chats" || ui.mobileChatOpen;
      if (document.visibilityState !== "visible" || typing || busyScreen || /^\/(auth|guest)(\/|$)/.test(window.location.pathname) ||
          document.querySelector('[role="dialog"], [aria-modal="true"], [data-notify-prompt]')) {
        timer = setTimeout(check, 15_000); return;
      }
      setNever(false); setMode({ kind: "android", automatic: true });
    };
    const open = () => { clearTimeout(timer); timer = setTimeout(check, ANDROID_OFFER_DELAY); };
    const resume = () => { if (document.visibilityState === "visible") { openedAt.current = Date.now(); open(); } };
    open();
    document.addEventListener("visibilitychange", resume);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", resume); };
  }, [insideDesktop, os, token, busy, mode, readAndroid, androidVersion]);

  useEffect(() => {
    if (mode?.automatic && !mode.started && (busy || !token)) { setMode(null); setNever(false); }
  }, [busy, token, mode]);

  const open = () => { setNever(read()?.never ?? false); setMode({ kind: "choose", automatic: false }); };
  const titleId = useId();
  const context = insideDesktop ? null : { os, installers, open, downloaded: () => answer("yes") };
  return <DesktopDownloadContext.Provider value={context}>{children}
    {!insideDesktop && mode?.kind === "offer" && createPortal(
      <aside className={s.offer} role="dialog" aria-labelledby={titleId}>
        <button type="button" className={s.close} aria-label="Напомнить о десктопной версии позже" onClick={() => answer("later")}><X size={16} /></button>
        <MonitorDown size={26} className={s.symbol} aria-hidden />
        <h2 id={titleId}>Скачать десктоп версию?</h2>
        <p>Quazar в отдельном окне на вашем компьютере. {os === "windows" ? "Тестовая версия для Windows." : "Тестовая версия для macOS."}</p>
        <div className={s.actions}>
          {os === "windows" ? <a className={s.primary} href={installers.windows.url} target="_blank" rel="noopener noreferrer" onClick={() => answer("yes")}>Да</a>
            : <button type="button" className={s.primary} onClick={() => setMode({ kind: "choose", automatic: true })}>Да</button>}
          <button type="button" className={s.secondary} onClick={() => answer("later")}>Позже</button>
          <button type="button" className={s.quiet} onClick={() => answer("no")}>Не хочу</button>
        </div>
        <label className={s.checkbox}><input type="checkbox" checked={never} onChange={event => setNever(event.target.checked)} />Больше не спрашивать</label>
        <p className={s.cooldown}>«Позже» — через неделю, «Не хочу» — через месяц.</p>
      </aside>, document.body)}
    {!insideDesktop && mode?.kind === "android" && androidVersion && createPortal(
      <aside className={s.offer} role="dialog" aria-labelledby={titleId}>
        <button type="button" className={s.close} aria-label="Напомнить о приложении позже" onClick={() => answerAndroid("later")}><X size={16} /></button>
        <Smartphone size={26} className={s.symbol} aria-hidden />
        <h2 id={titleId}>Приложение Quazar для Android</h2>
        <p>Уведомления о сообщениях и звонках, даже когда Quazar закрыт. Ставится с сайта и обновляется само.</p>
        <div className={s.actions}>
          <button type="button" className={s.primary} onClick={() => { answerAndroid("later"); setMode({ kind: "choose", automatic: false }); }}>Скачать</button>
          <button type="button" className={s.secondary} onClick={() => answerAndroid("later")}>Не сейчас</button>
        </div>
        <label className={s.checkbox}><input type="checkbox" checked={never} onChange={event => setNever(event.target.checked)} />Больше не показывать</label>
        <p className={s.cooldown}>«Не сейчас» — напомним при следующем открытии, но не раньше чем через 2 дня.</p>
      </aside>, document.body)}
    {!insideDesktop && mode?.kind === "choose" && createPortal(
      os === "android" && androidVersion && !mode.app ? <AndroidChoice version={androidVersion}
        onDownload={app => answerAndroid("download", app)} onClose={() => setMode(null)} />
        : os === "android" && androidVersion ? <AndroidDownload next={mode.app === "next"} version={androidVersion}
        onBack={() => setMode({ kind: "choose", automatic: false })} onClose={() => setMode(null)} />
        : os === "mobile" || os === "android" ? <MobileDownloadNotice onClose={() => setMode(null)} />
        : <DownloadChoices os={os} installers={installers} never={never} onNever={setNever} onDownload={() => answer("yes")} onClose={() => answer("later")} />,
      document.body)}
  </DesktopDownloadContext.Provider>;
}

function MobileDownloadNotice({ onClose }: { onClose(): void }) {
  return <Dialog title="Мобильное приложение" onClose={onClose}>
    <div className={s.mobileNotice}>
      <Smartphone size={36} className={s.symbol} aria-hidden />
      <p>Мобильное приложение почти готово, ожидайте уведомление</p>
      <button type="button" className={s.primary} autoFocus onClick={onClose}>Понятно</button>
    </div>
  </Dialog>;
}

function AndroidChoice({ version, onDownload, onClose }: { version: string; onDownload(app: AndroidApp): void; onClose(): void }) {
  return <Dialog title="Какое приложение скачать?" onClose={onClose}>
    <div className={s.choices}>
      <a className={s.installer} href={androidApkUrl({ version })} download onClick={() => onDownload("usual")} autoFocus>
        <Smartphone size={20} aria-hidden /><span>Обычное: Quazar {version}<small>Со звонками и уведомлениями. Обновляется само.</small></span><span aria-hidden>↓</span>
      </a>
      <a className={s.installer} href={ANDROID_NEXT_URL} download onClick={() => onDownload("next")}>
        <Smartphone size={20} aria-hidden /><span>Новое: Quazar Next<small>Пока только переписка, без звонков и уведомлений. Обновлять вручную.</small></span><span aria-hidden>↓</span>
      </a>
      <p className={s.hint}>Новое будет быстрее и круче. Сейчас это бета-версия, может содержать ошибки. Пишите о них в разделе обратной связи.<br />
        Можно поставить оба: они не мешают друг другу.</p>
      <button type="button" className={s.secondary} onClick={onClose}>Назад</button>
    </div>
  </Dialog>;
}

function AndroidDownload({ next, version, onBack, onClose }: {
  next: boolean; version: string; onBack(): void; onClose(): void;
}) {
  return <Dialog title={next ? "Quazar Next для Android" : "Quazar для Android"} onClose={onClose}>
    <div className={s.choices}>
      <p>Скачиваем Quazar {next ? "Next" : version}. Когда файл загрузится, установите его:</p>
      <a className={s.installer} href={next ? ANDROID_NEXT_URL : androidApkUrl({ version })} download>
        <Smartphone size={20} aria-hidden /><span>Скачать</span><span aria-hidden>↓</span>
      </a>
      <ol className={s.steps}>
        <li>Откройте скачанный файл {next ? "Quazar-Next.apk" : `Quazar-${version}-android.apk`}.</li>
        <li>Если Android спросит, разрешите браузеру устанавливать приложения.</li>
        <li>Если Android предупредит о приложении не из магазина, выберите «Подробнее» → «Всё равно установить».</li>
        <li>{next ? "Откройте Quazar Next и войдите. Обычное приложение останется на месте." : "Откройте Quazar, войдите и разрешите уведомления."}</li>
        {next && <li>О найденных ошибках пишите в раздел обратной связи.</li>}
      </ol>
      <button type="button" className={s.secondary} onClick={onBack}>Назад</button>
    </div>
  </Dialog>;
}

function DownloadChoices({ os, installers: all, never, onNever, onDownload, onClose }: {
  os: DownloadOS; installers: DesktopInstallers; never: boolean; onNever(value: boolean): void; onDownload(): void; onClose(): void;
}) {
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const dialog = content.current?.closest<HTMLElement>('[role="dialog"]');
    content.current?.querySelector<HTMLAnchorElement>("a")?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !dialog) return;
      const targets = [...dialog.querySelectorAll<HTMLElement>('button, a[href], input')].filter(el => !el.hasAttribute("disabled"));
      const first = targets[0], last = targets[targets.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    dialog?.addEventListener("keydown", trap);
    return () => { dialog?.removeEventListener("keydown", trap); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  const installers = os === "mac" ? [all.macArm, all.macIntel] : Object.values(all);
  return <Dialog title="Скачать десктоп версию" onClose={onClose}>
    <div className={s.choices} ref={content}>
      <p>{os === "mac" ? "Выберите процессор вашего Mac. Его можно посмотреть в меню Apple → «Об этом Mac»."
        : "Сборки доступны для Windows и macOS. Выберите версию для своего компьютера."}</p>
      {installers.map(installer => <a key={installer.url} className={s.installer} href={installer.url} target="_blank" rel="noopener noreferrer" onClick={onDownload}>
        <MonitorDown size={20} aria-hidden /><span>{installer.name}</span><span aria-hidden>↓</span>
      </a>)}
      <p className={s.hint}>Скачивание без регистрации.</p>
      <label className={s.checkbox}><input type="checkbox" checked={never} onChange={event => onNever(event.target.checked)} />Больше не спрашивать</label>
    </div>
  </Dialog>;
}
