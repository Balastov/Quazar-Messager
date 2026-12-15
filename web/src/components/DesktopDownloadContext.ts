import { createContext } from "react";
import type { DesktopInstallers, DownloadOS } from "../platform/desktopDownloads";

export interface DownloadsContext { os: DownloadOS; installers: DesktopInstallers; open(): void; downloaded(): void }
export const DesktopDownloadContext = createContext<DownloadsContext | null>(null);
