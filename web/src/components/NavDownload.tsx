import { useContext, useState } from "react";
import { Smartphone } from "lucide-react";
import DesktopDownloadButton from "./DesktopDownloadButton";
import { DesktopDownloadContext } from "./DesktopDownloadContext";
import { PhoneAppsDialog, phoneQrUseful } from "./PhoneApps";
import s from "./DesktopDownload.module.css";

/**
 * Значок «Скачать приложение» в левом меню, над «Обратной связью». Виден всегда: на сайте открывает
 * общее окно скачивания, в приложении для компьютера — только QR-коды для телефона.
 */
export default function NavDownload() {
  const downloads = useContext(DesktopDownloadContext);
  const [open, setOpen] = useState(false);
  if (downloads) return <DesktopDownloadButton variant="nav" />;
  if (!phoneQrUseful()) return null;
  const label = "Скачать приложение на телефон";
  return <>
    <button type="button" className={s.navButton} onClick={() => setOpen(true)} title={label} aria-label={label}>
      <Smartphone size={22} aria-hidden />
    </button>
    {open && <PhoneAppsDialog onClose={() => setOpen(false)} />}
  </>;
}
