import type { Track } from "livekit-client";

/** Своё наблюдение за видео: то, что LiveKit умеет только для своей страницы. */
interface ElementInfo {
  element: object;
  width(): number;
  height(): number;
  visible: boolean;
  pictureInPicture: boolean;
  visibilityChangedAt: number | undefined;
  handleResize?: () => void;
  handleVisibilityChanged?: () => void;
  observe(): void;
  stopObserving(): void;
}
interface AdaptiveTrack {
  isAdaptiveStream?: boolean;
  observeElementInfo?(info: ElementInfo): void;
  stopObservingElementInfo?(info: ElementInfo): void;
}

/**
 * Показать трек в video и вернуть «убрать». Видео в другом окне LiveKit считает невидимым (он сверяется со своей
 * страницей) и просит сервер остановить поток. Поэтому для такого видео сообщаем размер и видимость сами —
 * как для «картинки в картинке», чтобы показ шёл и при свёрнутом окне Quazar.
 */
export function attachScreen(track: Track, el: HTMLVideoElement): () => void {
  track.attach(el);
  const view = el.ownerDocument.defaultView;
  const adaptive = track as unknown as AdaptiveTrack;
  if (!view || view === window || !adaptive.isAdaptiveStream || !adaptive.observeElementInfo) {
    return () => void track.detach(el);
  }
  const resized = () => info.handleResize?.();
  const info: ElementInfo = {
    // Не само видео: иначе detach(el) снял бы наблюдение дважды.
    element: {},
    width: () => el.clientWidth,
    height: () => el.clientHeight,
    visible: true,
    pictureInPicture: true,
    visibilityChangedAt: 0,
    observe: () => view.addEventListener("resize", resized),
    stopObserving: () => view.removeEventListener("resize", resized),
  };
  adaptive.observeElementInfo(info);
  return () => {
    adaptive.stopObservingElementInfo?.(info);
    track.detach(el);
  };
}
