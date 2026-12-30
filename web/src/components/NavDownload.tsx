import { useContext, useState } from "react";
import { createPortal } from "react-dom";
import { MonitorDown, Smartphone } from "lucide-react";
import Dialog from "./constellation/Dialog";
import DesktopDownloadButton from "./DesktopDownloadButton";
import { DesktopDownloadContext, type DownloadsContext } from "./DesktopDownloadContext";
import { PhoneAppCodes, PhoneAppsDialog, phoneQrUseful } from "./PhoneApps";
import s from "./DesktopDownload.module.css";

/**
 * Значок «Скачать приложение» в левом меню, над «Обратной связью». Виден всегда: на сайте — версия
 * для компьютера и QR-коды для телефона, в приложении для компьютера — только QR-коды.
 */
export default function NavDownload() {
  const downloads = useContext(DesktopDownloadContext);
  const [open, setOpen] = useState(false);
  // Планшет с широким экраном: сканировать нечем, там своё окно скачивания.
  if (downloads && (downloads.os === "android" || downloads.os === "mobile")) return <DesktopDownloadButton variant="nav" />;
  if (!phoneQrUseful()) return null;
  const label = downloads ? "Скачать приложение" : "Скачать приложение на телефон";
  const Icon = downloads ? MonitorDown : Smartphone;
  const close = () => setOpen(false);
  return <>
    <button type="button" className={s.navButton} onClick={() => setOpen(true)} title={label} aria-label={label}>
      <Icon size={22} aria-hidden />
    </button>
    {open && (downloads ? <AllDownloads downloads={downloads} onClose={close} /> : <PhoneAppsDialog onClose={close} />)}
  </>;
}

function AllDownloads({ downloads: { os, installers: all, downloaded }, onClose }: { downloads: DownloadsContext; onClose(): void }) {
  const installers = os === "windows" ? [all.windows] : os === "mac" ? [all.macArm, all.macIntel] : Object.values(all);
  return createPortal(<Dialog title="Скачать приложение" onClose={onClose}>
    <div className={s.choices}>
      <h4 className={s.group}>На компьютер</h4>
      {os === "mac" && <p>Процессор вашего Mac указан в меню Apple → «Об этом Mac».</p>}
      {installers.map(installer => <a key={installer.url} className={s.installer} href={installer.url} target="_blank" rel="noopener noreferrer"
        onClick={() => { downloaded(); onClose(); }}>
        <MonitorDown size={20} aria-hidden /><span>{installer.name}</span><span aria-hidden>↓</span>
      </a>)}
      <h4 className={s.group}>На телефон</h4>
      <p>Наведите камеру телефона на код для своей системы.</p>
      <PhoneAppCodes />
    </div>
  </Dialog>, document.body);
}
