import { useContext } from "react";
import { MonitorDown, Smartphone } from "lucide-react";
import { DesktopDownloadContext } from "./DesktopDownloadContext";
import s from "./DesktopDownload.module.css";

export default function DesktopDownloadButton({ variant = "full" }: { variant?: "full" | "nav" }) {
  const context = useContext(DesktopDownloadContext);
  if (!context) return null;
  const phone = context.os === "mobile" || context.os === "android";
  const Icon = phone ? Smartphone : MonitorDown;
  const label = phone ? "Скачать мобильное приложение" : "Скачать приложение";
  return <button type="button" className={variant === "nav" ? s.navButton : s.downloadButton} onClick={context.open} title={variant === "nav" ? label : undefined}>
    <Icon size={variant === "nav" ? 22 : 19} aria-hidden /><span>{label}</span>
  </button>;
}
