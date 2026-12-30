import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { StarChannel, StarDetail } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { useRoomActivities } from "../../store/roomActivities";
import { useScreenWindow, type ScreenWindowTarget } from "../../store/screenWindow";
import { useStarsStore } from "../../store/stars";
import { useVoiceStore } from "../../store/voice";
import { desktop } from "../../platform/desktop";
import { RoomControls } from "./PlanetView";
import { apiError } from "./rules";
import { roomSharers, useStageScreens } from "./roomScreens";
import ScreenStages from "./ScreenStages";
import s from "./Constellation.module.css";

/**
 * Показ экрана в отдельном окне десктопа. Живёт на уровне мессенджера: в самом Quazar можно уйти в чат
 * или другой Спутник — показ и кнопки созвона остаются.
 */
export default function ScreenWindowHost() {
  const target = useScreenWindow((st) => st.target);
  const container = useScreenWindow((st) => st.container);
  const close = useScreenWindow((st) => st.close);
  const here = useVoiceStore((st) => st.status !== "idle" && st.channelId === target?.channelId);
  const detail = useStarsStore((st) => (target ? st.details[target.starId] : undefined));
  const channel = detail?.channels.find((c) => c.id === target?.channelId);
  const sharing = !!target && !!detail?.voice?.[target.channelId]?.some((p) => p.screen_sharing);
  const alive = here && !!channel && sharing;

  // Вышли из комнаты, показ закончился или вышли из аккаунта — окно больше не нужно.
  useEffect(() => { if (target && !alive) close(); }, [target, alive, close]);
  useEffect(() => () => useScreenWindow.getState().close(), []);

  if (!target || !container || !detail || !channel || !alive) return null;
  return createPortal(<ScreenWindowView target={target} container={container} detail={detail} channel={channel} />, container);
}

function ScreenWindowView({ target, container, detail, channel }: {
  target: ScreenWindowTarget; container: HTMLElement; detail: StarDetail; channel: StarChannel;
}) {
  const myId = useAuthStore((st) => st.user?.id);
  const pointers = useRoomActivities((st) => st.rooms[channel.id]?.pointers);
  const { full, displays, close } = useScreenWindow();
  const [error, setError] = useState<string | null>(null);
  const moderate = (action: () => Promise<unknown>) => {
    setError(null);
    action().catch((err) => setError(apiError(err)));
  };
  const all = useStageScreens(detail, channel, roomSharers(detail, channel, myId, moderate,
    (text) => (container.ownerDocument.defaultView ?? window).confirm(text)), setError);
  // Смотрели один показ, а он закончился, — остаёмся с тем, что идёт.
  const one = target.sharerId ? all.filter((sc) => sc.userId === target.sharerId) : all;
  const bridge = desktop();
  return (
    <>
      <ScreenStages
        screens={one.length ? one : all}
        placeInside={detail.kind !== "gaming" ? "в Комнате" : "на Планете"}
        people={detail.voice?.[channel.id]?.length}
        pointers={Object.values(pointers ?? {})}
        miniControls={<RoomControls detail={detail} channel={channel} mini />}
        windowed={{
          onExit: close,
          actions: <>
            <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => bridge?.screenWindow?.("full")}>
              {full ? "Показать в окне" : "На весь экран"}
            </button>
            {displays > 1 && <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => bridge?.screenWindow?.("move")}>
              На другой монитор
            </button>}
          </>,
        }}
      />
      {error && <div className={s.notice} role="alert">
        <span className={s.noticeText}>{error}</span>
        <button type="button" className={s.close} onClick={() => setError(null)} aria-label="Закрыть">✕</button>
      </div>}
    </>
  );
}
