export type ScreenMode = "detail" | "motion";
type CaptureOptions = DisplayMediaStreamOptions & {
  systemAudio: "include" | "exclude";
  windowAudio: "window" | "exclude";
  selfBrowserSurface: "exclude";
  surfaceSwitching: "include";
};

export const NO_SCREEN_AUDIO = "Браузер не передал звук выбранного источника. Если в окне выбора есть пункт передачи звука, включите его; либо выберите другой источник, например вкладку браузера.";

type ScreenAudioConstraints = MediaTrackConstraints & { restrictOwnAudio?: boolean };

/** Linux: restrictOwnAudio браузер «поддерживает», но системный звук там без него — не работает. */
function isLinux(nav: Navigator): boolean {
  const platform = (nav as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? "";
  const ua = nav.userAgent ?? "";
  return platform === "Linux" || (/Linux/.test(ua) && !/Android/.test(ua));
}

/**
 * Звук трансляции без звука самого Квазара: иначе в системный звук попадают голоса собеседников
 * из комнаты или звонка, и они слышат сами себя. restrictOwnAudio — Chrome 141+ и десктоп (Electron 45)
 * на Windows и macOS: из системного звука вырезается всё, что играет сам Квазар. Где его нет (Linux,
 * старые браузеры) — эхоподавление на звуке трансляции: оно вычищает то, что Квазар сам воспроизводит.
 */
export function screenAudioConstraints(nav: Navigator = navigator): ScreenAudioConstraints {
  const supported = (nav.mediaDevices?.getSupportedConstraints?.() as Record<string, boolean> | undefined) ?? {};
  return supported.restrictOwnAudio && !isLinux(nav) ? { restrictOwnAudio: true } : { echoCancellation: true };
}

/** Только звук выбранного источника — микрофон вместо него никогда не запрашиваем. */
export async function captureScreen(shareAudio: boolean, mode: ScreenMode = "detail"): Promise<MediaStream> {
  const options: CaptureOptions = {
    video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: mode === "motion" ? 30 : 15, max: mode === "motion" ? 30 : 15 } },
    audio: shareAudio ? screenAudioConstraints() : false,
    systemAudio: shareAudio ? "include" : "exclude",
    windowAudio: shareAudio ? "window" : "exclude",
    selfBrowserSurface: "exclude", surfaceSwitching: "include",
  };
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  const video = stream.getVideoTracks()[0];
  if (!video) { stream.getTracks().forEach((track) => track.stop()); throw new Error("Экран не выбран"); }
  video.contentHint = mode;
  if (!shareAudio) {
    for (const track of stream.getAudioTracks()) { track.stop(); stream.removeTrack(track); }
  }
  return stream;
}
