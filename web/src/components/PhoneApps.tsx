import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Smartphone } from "lucide-react";
import qrcode from "qrcode-generator";
import { PHONE_APP_URLS, type PhoneOS } from "../platform/phoneApps";
import { inAndroidApp } from "../platform/android";
import { inIosApp } from "../platform/ios";
import { isMobileDevice } from "../utils/device";
import Dialog from "./constellation/Dialog";
import s from "./PhoneApps.module.css";

const APPS: { os: PhoneOS; name: string; hint: string }[] = [
  { os: "android", name: "Android", hint: "Приложение скачается сразу, без магазина" },
  { os: "iphone", name: "iPhone и iPad", hint: "Приложения пока нет — покажем, как поставить Quazar на экран «Домой»" },
];

/** QR показываем только на компьютере: на самом телефоне сканировать нечем, там есть кнопка скачивания. */
export function phoneQrUseful(): boolean {
  return !isMobileDevice() && !inAndroidApp() && !inIosApp();
}

function AppQr({ os, name }: { os: PhoneOS; name: string }) {
  const svg = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(PHONE_APP_URLS[os]);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  }, [os]);
  // SVG собран библиотекой из нашего постоянного адреса — без пользовательского текста.
  return <div className={s.qr} role="img" aria-label={`QR-код: Quazar для ${name}`} dangerouslySetInnerHTML={{ __html: svg }} />;
}

export function PhoneAppCodes() {
  return <div className={s.apps}>
    {APPS.map(app => <div key={app.os} className={s.app}>
      <AppQr os={app.os} name={app.name} />
      <strong>{app.name}</strong>
      <span className={s.hint}>{app.hint}</span>
      <span className={s.address}>{PHONE_APP_URLS[app.os].replace("https://", "")}</span>
    </div>)}
  </div>;
}

export function PhoneAppsDialog({ onClose }: { onClose(): void }) {
  return createPortal(<Dialog title="Quazar на телефон" onClose={onClose}>
    <p className={s.lead}>Наведите камеру телефона на код для своей системы.</p>
    <PhoneAppCodes />
  </Dialog>, document.body);
}

/** Кнопка с окном; вид кнопки задаёт место, где она стоит. */
export default function PhoneAppsButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  if (!phoneQrUseful()) return null;
  return <>
    <button type="button" className={`${s.button} ${className ?? ""}`} onClick={() => setOpen(true)}>
      <Smartphone size={18} aria-hidden />Quazar на телефон
    </button>
    {open && <PhoneAppsDialog onClose={() => setOpen(false)} />}
  </>;
}
