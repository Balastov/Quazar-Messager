import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import QuazarMark from "../components/brand/QuazarMark";
import { currentApk, phonePage } from "../platform/phoneApps";
import { detectDownloadOS } from "../platform/desktopDownloads";
import { useAuthStore } from "../store/auth";
import s from "./AuthPage.module.css";
import g from "./GetAppPage.module.css";

/** quazar-msg.ru/get/android и /get/iphone — сюда ведут QR-коды «Quazar на телефон». Вход не нужен. */
export default function GetAppPage({ navigate = url => window.location.assign(url) }: { navigate?: (url: string) => void }) {
  const { os } = useParams();
  const page = phonePage(os, navigator);
  const signedIn = useAuthStore(st => !!st.token);
  useEffect(() => { document.title = page === "android" ? "Quazar для Android" : "Quazar на iPhone и iPad"; }, [page]);
  return <div className={s.root}><div className={s.card}>
    <QuazarMark className={`${s.logoMark} ${g.mark}`} />
    <div className={`${s.formCard} ${g.panel}`}>
      {page === "android" ? <AndroidApp navigate={navigate} /> : <IphoneApp />}
      <div className={g.links}>
        {page === "android" ? <Link to="/get/iphone">У меня iPhone или iPad</Link> : <Link to="/get/android">У меня Android</Link>}
        <Link to={signedIn ? "/" : "/auth"}>Открыть Quazar в браузере</Link>
      </div>
    </div>
  </div></div>;
}

function AndroidApp({ navigate }: { navigate: (url: string) => void }) {
  const [apk, setApk] = useState<{ version: string; url: string } | null>(null);
  const [failed, setFailed] = useState(false);
  // Само скачивается только на Android: на iPhone и компьютере этот файл не нужен.
  const [auto] = useState(() => detectDownloadOS(navigator) === "android");
  const started = useRef(false);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(() => {
    request.current?.abort();
    const controller = request.current = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    setFailed(false);
    currentApk(controller.signal).then(value => {
      if (request.current !== controller) return;
      setApk(value);
      if (auto && !started.current) { started.current = true; navigate(value.url); }
    }, () => { if (request.current === controller) setFailed(true); }).finally(() => clearTimeout(timeout));
  }, [auto, navigate]);
  const loadOnce = useRef(load);
  useEffect(() => {
    loadOnce.current();
    return () => { request.current?.abort(); request.current = null; };
  }, []);

  return <>
    <h1 className={s.formTitle}>Quazar для Android</h1>
    {failed ? <>
      <p className={g.text} role="alert">Не удалось узнать, какая версия сейчас последняя. Проверьте интернет и попробуйте ещё раз.</p>
      <button type="button" className={s.primary} onClick={load}>Попробовать ещё раз</button>
    </> : !apk ? <p className={g.text} role="status">Готовим скачивание…</p> : <>
      <p className={g.text} role="status">{auto ? `Скачиваем Quazar ${apk.version}. Если скачивание не началось, нажмите кнопку.`
        : `Версия ${apk.version}. Файл нужно открыть на телефоне с Android.`}</p>
      <a className={`${s.primary} ${g.download}`} href={apk.url} download>Скачать для Android</a>
    </>}
    <ol className={g.steps}>
      <li>Откройте скачанный файл{apk && ` Quazar-${apk.version}-android.apk`}.</li>
      <li>Если Android спросит, разрешите браузеру устанавливать приложения.</li>
      <li>Если Android предупредит о приложении не из магазина, выберите «Подробнее» → «Всё равно установить».</li>
      <li>Откройте Quazar, войдите и разрешите уведомления.</li>
    </ol>
  </>;
}

function IphoneApp() {
  return <>
    <h1 className={s.formTitle}>Quazar на iPhone и iPad</h1>
    <p className={g.text}>Приложения в App Store пока нет. Поставьте Quazar на экран «Домой» — он будет открываться в своём окне и присылать уведомления.</p>
    <ol className={g.steps}>
      <li>Откройте эту страницу в Safari.</li>
      <li>Нажмите «Поделиться» — квадрат со стрелкой вверх. Если его не видно, он в меню «•••».</li>
      <li>Выберите «На экран „Домой“» и нажмите «Добавить».</li>
      <li>Откройте Quazar с экрана «Домой», войдите и разрешите уведомления. Для них нужна iOS 16.4 или новее.</li>
    </ol>
  </>;
}
