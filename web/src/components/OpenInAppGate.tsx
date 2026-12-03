import { useEffect, useRef, useState, type ReactNode } from "react";
import QuazarMark from "./brand/QuazarMark";
import DesktopDownloadButton from "./DesktopDownloadButton";
import {
  APP_MISSING_PARAM, androidLinkUrl, desktopLinkUrl, linkApp, readLinkChoice, saveLinkChoice, type LinkApp,
} from "../platform/appLinks";
import { desktop } from "../platform/desktop";
import { inAndroidApp } from "../platform/android";
import { inIosApp } from "../platform/ios";
import { navigateDesktop, tryLaunchDesktop } from "../platform/launchDesktop";
import s from "../pages/AuthPage.module.css";
import d from "./DesktopDownload.module.css";
import g from "./OpenInAppGate.module.css";

type Step = "ask" | "launching" | "opened" | "missing";

/** Можно ли открыть ссылку в приложении: путь из appLinkPath и браузер на ПК или Android (не само приложение). */
export function gateFor(link: string | null, browser = navigator): { app: LinkApp; url: string } | null {
  if (!link || desktop() || inAndroidApp() || inIosApp()) return null;
  const app = linkApp(browser);
  const url = app === "desktop" ? desktopLinkUrl(link) : app === "android" ? androidLinkUrl(window.location.origin, link) : null;
  return app && url ? { app, url } : null;
}

/**
 * Ссылку на Quazar открыли в браузере — как в Zoom: «Открыть в приложении?», выбор можно запомнить.
 * Браузер не знает, установлено ли приложение: открылось (страница потеряла фокус) — значит, есть.
 */
export default function OpenInAppGate({ link, missing = false, children, navigate = navigateDesktop }: {
  /** missing — Android вернул на сайт: приложения нет (адрес читают до capturePendingInvite, он его меняет). */
  link: string | null; missing?: boolean; children: ReactNode; navigate?: (url: string) => void;
}) {
  const [target] = useState(() => gateFor(link));
  const [step, setStep] = useState<Step | null>(() => {
    if (!target) return null;
    if (missing) return "missing";
    const choice = readLinkChoice();
    return choice === "browser" ? null : choice === "app" ? "launching" : "ask";
  });
  const [remember, setRemember] = useState(false);
  const stop = useRef<(() => void) | null>(null);

  const launch = () => {
    if (!target) return;
    stop.current?.();
    setStep("launching");
    stop.current = tryLaunchDesktop(() => setStep("missing"), () => setStep("opened"), navigate, target.url);
  };
  // Запомнили «в приложении» — открываем сразу, без вопроса.
  useEffect(() => {
    if (step === "launching" && !stop.current) launch();
    return () => { stop.current?.(); stop.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has(APP_MISSING_PARAM)) return;
    // Вернулись из Android без приложения — убираем пометку из адреса.
    const url = new URL(window.location.href);
    url.searchParams.delete(APP_MISSING_PARAM);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [missing]);

  if (!target || step === null) return <>{children}</>;
  const openApp = () => { if (remember) saveLinkChoice("app"); launch(); };
  const stay = () => {
    if (remember) saveLinkChoice("browser");
    stop.current?.(); stop.current = null;
    setStep(null);
  };
  const where = target.app === "desktop" ? "на компьютере" : "на телефоне";
  return <div className={s.root}><div className={s.card} role="dialog" aria-labelledby="open-in-app-title">
    <QuazarMark className={`${s.logoMark} ${g.mark}`} />
    <div className={`${s.formCard} ${g.panel}`}>
    {step === "ask" ? <>
      <h1 id="open-in-app-title" className={s.formTitle}>Открыть в приложении Quazar?</h1>
      <p className={g.text}>Если Quazar установлен {where}, ссылка откроется в нём.</p>
      <div className={s.actions}>
        <button type="button" className={s.primary} onClick={openApp}>Открыть приложение</button>
        <button type="button" className={s.ghost} onClick={stay}>Продолжить в браузере</button>
      </div>
      <label className={`${d.checkbox} ${g.remember}`}><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />Запомнить выбор</label>
    </> : step === "missing" ? <>
      <h1 id="open-in-app-title" className={s.formTitle}>Приложение не открылось</h1>
      <p className={g.text}>{target.app === "android"
        ? "Похоже, Quazar для Android не установлен или его пора обновить."
        : "Похоже, Quazar не установлен на этом компьютере."} Установите его или продолжите в браузере.</p>
      <div className={s.actions}>
        <DesktopDownloadButton />
        <button type="button" className={s.ghost} onClick={stay}>Продолжить в браузере</button>
        <button type="button" className={s.skip} onClick={launch}>Попробовать ещё раз</button>
      </div>
    </> : <>
      <h1 id="open-in-app-title" className={s.formTitle}>{step === "opened" ? "Ссылка открыта в Quazar" : "Открываем Quazar…"}</h1>
      <p className={g.text}>{target.app === "desktop"
        ? "Если браузер спросит, разрешите открыть Quazar. Отметьте «Всегда разрешать», чтобы он не спрашивал каждый раз."
        : "Если приложение не открылось, попробуйте ещё раз."}</p>
      <div className={s.actions}>
        <button type="button" className={s.primary} onClick={launch}>Открыть ещё раз</button>
        <button type="button" className={s.ghost} onClick={stay}>Продолжить в браузере</button>
      </div>
    </>}
    </div>
  </div></div>;
}
