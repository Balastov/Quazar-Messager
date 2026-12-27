/** detail — чётко, 15 к/с; motion — плавно, 30 к/с; ultra — 1440p и 60 к/с, с Quazar Premium. */
export type ScreenMode = "detail" | "motion" | "ultra";

/** Кадр и частота трансляции для режима. */
export function screenQuality(mode: ScreenMode): { width: number; height: number; fps: number; maxBitrate: number } {
  if (mode === "ultra") return { width: 2560, height: 1440, fps: 60, maxBitrate: 8_000_000 };
  if (mode === "motion") return { width: 1920, height: 1080, fps: 30, maxBitrate: 3_000_000 };
  return { width: 1920, height: 1080, fps: 15, maxBitrate: 2_500_000 };
}
type CaptureOptions = DisplayMediaStreamOptions & {
  systemAudio: "include" | "exclude";
  windowAudio: "window" | "exclude";
  selfBrowserSurface: "exclude";
  surfaceSwitching: "include";
};

export const NO_SCREEN_AUDIO = "Браузер не передал звук выбранного источника. Если в окне выбора есть пункт передачи звука, включите его; либо выберите другой источник, например вкладку браузера.";

/** Качество звука трансляции, бит/с: музыка и фильмы, а не голос. То же в Комнатах и на Планетах. */
export const SCREEN_AUDIO_BITRATE = 128_000;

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
 * старые браузеры) — эхоподавление на звуке трансляции: оно вычищает то, что Квазар сам воспроизводит,
 * но звук при этом моно.
 *
 * Обработку для микрофона выключаем явно: по умолчанию Chrome включает её и здесь, и фильм или музыка
 * звучат как «экранка» — моно, тише, с подавлением «шума» и прыгающей громкостью.
 */
export function screenAudioConstraints(nav: Navigator = navigator): ScreenAudioConstraints {
  const supported = (nav.mediaDevices?.getSupportedConstraints?.() as Record<string, boolean> | undefined) ?? {};
  const plain = { noiseSuppression: false, autoGainControl: false };
  return supported.restrictOwnAudio && !isLinux(nav)
    ? { ...plain, restrictOwnAudio: true, echoCancellation: false, channelCount: 2 }
    : { ...plain, echoCancellation: true };
}

/** Только звук выбранного источника — микрофон вместо него никогда не запрашиваем. */
export async function captureScreen(shareAudio: boolean, mode: ScreenMode = "detail"): Promise<MediaStream> {
  const options: CaptureOptions = {
    video: (() => {
      const q = screenQuality(mode);
      return { width: { ideal: q.width }, height: { ideal: q.height }, frameRate: { ideal: q.fps, max: q.fps } };
    })(),
    audio: shareAudio ? screenAudioConstraints() : false,
    systemAudio: shareAudio ? "include" : "exclude",
    windowAudio: shareAudio ? "window" : "exclude",
    selfBrowserSurface: "exclude", surfaceSwitching: "include",
  };
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  const video = stream.getVideoTracks()[0];
  if (!video) { stream.getTracks().forEach((track) => track.stop()); throw new Error("Экран не выбран"); }
  video.contentHint = mode === "detail" ? "detail" : "motion";
  if (!shareAudio) {
    for (const track of stream.getAudioTracks()) { track.stop(); stream.removeTrack(track); }
  }
  return stream;
}
