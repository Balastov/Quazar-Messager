import type { StarChannel, StarDetail } from "../../api/stars";
import { starsApi } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { pointerSharers, useRoomActivities } from "../../store/roomActivities";
import { useVoiceStore } from "../../store/voice";
import ScreenAudioControls, { ShareScreenAudioToggle } from "../ScreenAudioControls";
import { apiError, can, canStopScreen, presenceName } from "./rules";
import type { StageScreen } from "./ScreenStages";

/** Кто показывает экран: в игровой Планете — один, в рабочей Комнате — до двух. */
export interface RoomSharer {
  userId: string;
  name: string;
  /** Остановить: свой показ — всегда, чужой — модератор, у гостя — ещё и главный в комнате. */
  onStop?: () => void;
}

/**
 * Кто показывает экран — решает сервер; чужие треки экрана без слота не показываем. Порядок — как входили.
 * ask — вопрос в том окне, где нажали: показ бывает и в отдельном.
 */
export function roomSharers(detail: StarDetail, channel: StarChannel, myId: string | undefined,
  moderate: (action: () => Promise<unknown>) => void, ask: (text: string) => boolean = (text) => window.confirm(text)): RoomSharer[] {
  return (detail.voice?.[channel.id] ?? []).filter((p) => p.screen_sharing).map((p) => {
    const name = presenceName(detail, p);
    const role = detail.members.find((m) => m.user.id === p.user_id)?.role;
    // У гостя по ссылке роли нет: его показ, как и микрофон, останавливает модератор или главный в комнате.
    const canStop = p.user_id !== myId && (p.user_id.startsWith("guest-") || p.visitor
      ? can(detail, "voice_moderate") || !!detail.voice?.[channel.id]?.some((host) => host.user_id === myId && host.is_host)
      : !!role && canStopScreen(detail, role));
    return {
      userId: p.user_id,
      name,
      onStop: p.user_id === myId
        ? () => void useVoiceStore.getState().stopScreenShare()
        : canStop
          ? () => {
              if (ask(`Остановить показ экрана ${name}?`)) moderate(() => starsApi.stopScreenOf(detail.id, channel.id, p.user_id));
            }
          : undefined,
    };
  });
}

/** Мне сейчас нельзя менять комнату: нет связи, не приняты правила или тайм-аут. */
export function useRoomReadOnly(detail: StarDetail): boolean {
  const myId = useAuthStore((st) => st.user?.id);
  const status = useVoiceStore((st) => st.status);
  const me = detail.members.find((m) => m.user.id === myId);
  return status !== "connected" || detail.rules_accepted === false ||
    !!(me?.timeout_until && Date.parse(me.timeout_until) > Date.now());
}

/** Показы комнаты со всеми кнопками — одинаковые в самой Комнате и в отдельном окне. */
export function useStageScreens(detail: StarDetail, channel: StarChannel, sharers: RoomSharer[],
  onError: (text: string) => void): StageScreen[] {
  const myId = useAuthStore((st) => st.user?.id);
  const screens = useVoiceStore((st) => st.screens);
  const hiddenScreens = useVoiceStore((st) => st.hiddenScreens);
  const setScreenVisible = useVoiceStore((st) => st.setScreenVisible);
  const screenAudioAvailable = useVoiceStore((st) => st.screenAudioAvailable);
  const screenAudioSharing = useVoiceStore((st) => st.screenAudioSharing);
  const setScreenAudioSharing = useVoiceStore((st) => st.setScreenAudioSharing);
  const addScreenAudio = useVoiceStore((st) => st.addScreenAudio);
  const room = useRoomActivities((st) => st.rooms[channel.id]);
  const setPointers = useRoomActivities((st) => st.setPointers);
  const point = useRoomActivities((st) => st.point);
  const readOnly = useRoomReadOnly(detail);
  const withPointers = room ? pointerSharers(room) : [];
  return sharers.map((sharer) => {
    const mine = sharer.userId === myId;
    const screen = screens.find((sc) => sc.userId === sharer.userId) ?? null;
    const pointersOn = withPointers.includes(sharer.userId);
    return {
      userId: sharer.userId, name: sharer.name, screen, isMine: mine, onStop: sharer.onStop,
      viewing: mine || !hiddenScreens.includes(sharer.userId),
      onToggleView: mine ? undefined : () => setScreenVisible(sharer.userId, hiddenScreens.includes(sharer.userId)),
      pointersEnabled: pointersOn,
      audioControls: mine ? <ShareScreenAudioToggle enabled={screenAudioSharing} available={screenAudioAvailable} onAdd={() => void addScreenAudio()}
        onChange={(enabled) => void setScreenAudioSharing(enabled).catch((err) => onError(apiError(err, "Не удалось изменить передачу звука")))} />
        // Два показа — у каждого своя громкость.
        : <ScreenAudioControls available={!!screen?.hasAudio} sharerId={sharers.length > 1 ? sharer.userId : undefined}
          label={sharers.length > 1 ? sharer.name : undefined} />,
      onPoint: !readOnly && pointersOn ? (x, y) => point(detail.id, channel.id, sharer.userId, x, y) : undefined,
      onTogglePointers: mine && room?.ready && !readOnly ? () => {
        void setPointers(detail.id, channel.id, !pointersOn).catch((err) => onError(apiError(err, "Не удалось изменить указатели")));
      } : undefined,
    };
  });
}
