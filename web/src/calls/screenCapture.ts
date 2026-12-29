import { desktop } from "../platform/desktop";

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
  audioSelection?: "preferred";
};

/** Умеет ли браузер отдавать звук экрана вообще: Safari и Firefox — нет, никакой источник не поможет. */
export function canCaptureScreenAudio(ua: string = navigator.userAgent ?? ""): boolean {
  return !/Firefox\//.test(ua) && !(/Safari\//.test(ua) && !/Chrom(e|ium)\//.test(ua));
}

export const BROWSER_WITHOUT_AUDIO = "Этот браузер не умеет передавать звук показа. Со звуком экран показывают Chrome, Edge, Яндекс Браузер и приложение Quazar для компьютера.";

/** Захват со звуком отказал целиком: без звука показ, скорее всего, пойдёт. */
export const NO_CAPTURE_WITH_AUDIO = "Не удалось захватить экран со звуком. Попробуйте другой источник или начните показ, выбрав «Поделиться звуком — Нет».";

/** Что будет со звуком — до выбора источника. */
export function screenAudioHint(): string {
  if (desktop()) return "Передаётся звук всего компьютера, кроме самого Quazar, даже если вы показываете одно окно." +
    (desktop()?.platform === "darwin" ? " Когда Mac попросит разрешение на запись звука, согласитесь." : "");
  if (!canCaptureScreenAudio()) return BROWSER_WITHOUT_AUDIO;
  return "Далее браузер спросит, что показать. Проверьте, что переключатель звука там включён. Надёжнее всего выбрать вкладку: звук экрана и окон отдаёт не каждая система.";
}

/** Показ пошёл, а звука нет: почему и что сделать. */
export function noScreenAudioText(): string {
  if (desktop()?.platform === "darwin") return "Mac не дал записать звук. Разрешите Quazar запись системного звука: Системные настройки → Конфиденциальность и безопасность → Запись экрана и системного звука. Затем нажмите «Включить звук».";
  if (desktop()) return "Система не отдала звук. Нажмите «Включить звук» и в окне выбора оставьте галочку «Передавать весь системный звук».";
  if (!canCaptureScreenAudio()) return BROWSER_WITHOUT_AUDIO;
  return "Браузер не отдал звук выбранного источника. Нажмите «Включить звук», выберите вкладку или весь экран и проверьте, что в окне браузера включён переключатель звука.";
}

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
  const withAudio = shareAudio && canCaptureScreenAudio();
  const options: CaptureOptions = {
    video: (() => {
      const q = screenQuality(mode);
      return { width: { ideal: q.width }, height: { ideal: q.height }, frameRate: { ideal: q.fps, max: q.fps } };
    })(),
    audio: withAudio ? screenAudioConstraints() : false,
    systemAudio: withAudio ? "include" : "exclude",
    windowAudio: withAudio ? "window" : "exclude",
    // Иначе для экрана и окна Chrome показывает переключатель звука выключенным, и показ уходит немым.
    ...(withAudio ? { audioSelection: "preferred" as const } : {}),
    selfBrowserSurface: "exclude", surfaceSwitching: "include",
  };
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  const video = stream.getVideoTracks()[0];
  if (!video) { stream.getTracks().forEach((track) => track.stop()); throw new Error("Экран не выбран"); }
  video.contentHint = mode === "detail" ? "detail" : "motion";
  for (const track of stream.getAudioTracks()) {
    // Без разрешения на запись звука Mac отдаёт дорожку, которая уже закончилась: это не звук.
    if (!shareAudio || track.readyState === "ended") { track.stop(); stream.removeTrack(track); }
  }
  return stream;
}
