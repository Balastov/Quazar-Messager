/**
 * Запись встречи, которую веду я (пишет мой браузер, см. voice/meetingRecorder.ts).
 *
 * Перед выходом из комнаты запись останавливается и дописывает хвост; вышел из комнаты иначе
 * (обрыв, перешёл в другую) — тоже останавливается.
 *
 * Бронь «Записывать встречу» (backend app/core/auto_record.py): сервер просит включить запись
 * (star_auto_record) — включаем сами, если я в этой комнате и браузер умеет писать. Не вышло — молчим:
 * через 15 секунд сервер попросит другого участника. Когда в моей комнате кто-то включил запись,
 * играет короткий сигнал (флаг recording в присутствии комнаты), когда запись закончилась — другой.
 *
 * Пауза — состояние на сервере (recording_paused_at в присутствии): поставить на паузу может включивший
 * или модератор, браузер включившего ставит на паузу свой MediaRecorder, когда видит её в присутствии
 * (свою паузу — сразу по нажатию). На паузу и обратно — те же сигналы, что при выключении и включении.
 */
import { create } from "zustand";
import { starsApi } from "../api/stars";
import { apiError } from "../components/constellation/rules";
import { playStarSound } from "../sounds/starSounds";
import { canRecordMeetings, MeetingRecorder } from "../voice/meetingRecorder";
import { socket } from "../ws/socket";
import { useAuthStore } from "./auth";
import { useStarsStore } from "./stars";
import { setBeforeLeave, useVoiceStore } from "./voice";

interface RecordingState {
  /** Идущая моя запись: в какой комнате, с какого времени и не на паузе ли. */
  active: { starId: string; channelId: string; startedAt: number; paused: boolean } | null;
  starting: boolean;
  stopping: boolean;
  /** Что сказать: не получилось начать или запись остановилась сама. */
  notice: string | null;

  start: (starId: string, channelId: string, roomName: string, bookingId?: string) => Promise<void>;
  /** leaving — выхожу из комнаты, а не нажал «Остановить». */
  stop: (leaving?: boolean) => Promise<void>;
  /** Модератор останавливает чужую запись в комнате. */
  stopInRoom: (starId: string, channelId: string) => Promise<void>;
  /** Поставить мою запись на паузу или продолжить. */
  setPaused: (paused: boolean) => Promise<void>;
  /** Модератор ставит чужую запись в комнате на паузу или продолжает её. */
  pauseInRoom: (starId: string, channelId: string, paused: boolean) => Promise<void>;
  clearNotice: () => void;
}

let recorder: MeetingRecorder | null = null;

export const useRecordingStore = create<RecordingState>((set, get) => ({
  active: null,
  starting: false,
  stopping: false,
  notice: null,

  start: async (starId, channelId, roomName, bookingId) => {
    if (recorder || get().starting) return;
    set({ starting: true, notice: null });
    try {
      const next = await MeetingRecorder.start({
        starId,
        channelId,
        roomName,
        bookingId,
        onEnded: (message) => {
          if (recorder !== next) return;
          recorder = null;
          setBeforeLeave(null);
          set({ active: null, notice: message });
        },
      });
      // Пока начинали, успели выйти из комнаты — сразу останавливаем.
      const voice = useVoiceStore.getState();
      if (voice.status === "idle" || voice.channelId !== channelId) {
        await next.stop();
        return;
      }
      recorder = next;
      setBeforeLeave(() => get().stop(true));
      set({
        active: { starId, channelId, startedAt: next.startedAt, paused: false },
        // Включилась без нажатия — объясняем, откуда запись и что её ведёт моё приложение.
        notice: bookingId ? "Запись включилась сама — так задано в брони встречи. Её ведёт ваше приложение: " +
          "если выйдете, запись продолжит другой участник." : null,
      });
    } catch (err) {
      // По брони не вышло — запись включит приложение другого участника, человеку говорить нечего.
      if (bookingId) return;
      set({ notice: err instanceof Error && !("isAxiosError" in err) ? err.message : apiError(err) });
    } finally {
      set({ starting: false });
    }
  },

  stop: async (leaving = false) => {
    const current = recorder;
    if (!current) return;
    recorder = null;
    setBeforeLeave(null);
    set({ stopping: true, active: null });
    try {
      await current.stop(leaving);
    } finally {
      set({ stopping: false });
    }
  },

  stopInRoom: async (starId, channelId) => {
    set({ notice: null });
    try {
      await starsApi.stopRoomRecording(starId, channelId);
    } catch (err) {
      set({ notice: apiError(err, "Не получилось остановить запись") });
    }
  },

  setPaused: async (paused) => {
    const current = recorder;
    const active = get().active;
    if (!current || !active || active.paused === paused) return;
    // Сразу у себя: «поставил на паузу» не должно записать ещё полсекунды разговора.
    current.setPaused(paused);
    set({ active: { ...active, paused }, notice: null });
    try {
      await starsApi.pauseRoomRecording(active.starId, active.channelId, paused);
    } catch (err) {
      if (recorder !== current) return;
      current.setPaused(!paused);
      const now = get().active;
      if (now) set({ active: { ...now, paused: !paused } });
      set({ notice: apiError(err, paused ? "Не получилось поставить запись на паузу" : "Не получилось продолжить запись") });
    }
  },

  pauseInRoom: async (starId, channelId, paused) => {
    set({ notice: null });
    try {
      await starsApi.pauseRoomRecording(starId, channelId, paused);
    } catch (err) {
      set({ notice: apiError(err, paused ? "Не получилось поставить запись на паузу" : "Не получилось продолжить запись") });
    }
  },

  clearNotice: () => set({ notice: null }),
}));

// Вышел из комнаты без кнопки (обрыв связи, перешёл в другую) — останавливаем запись.
useVoiceStore.subscribe((voice) => {
  if (recorder && (voice.status === "idle" || voice.channelId !== recorder.channelId)) {
    void useRecordingStore.getState().stop(true);
  }
});

/** Сервер просит включить запись по брони: я в этой комнате, запись ещё не идёт. */
export function autoRecordRoomName(
  event: { star_id: string; channel_id: string },
  state: { voiceStatus: string; voiceChannelId: string | null; recording: boolean; capable: boolean },
  roomName: (starId: string, channelId: string) => string | undefined,
): string | null {
  if (!state.capable || state.recording) return null;
  if (state.voiceStatus !== "connected" || state.voiceChannelId !== event.channel_id) return null;
  return roomName(event.star_id, event.channel_id) ?? "Комната";
}

socket.on((event) => {
  if (event.type !== "star_auto_record") return;
  const voice = useVoiceStore.getState();
  const rec = useRecordingStore.getState();
  const room = autoRecordRoomName(
    event,
    { voiceStatus: voice.status, voiceChannelId: voice.channelId, recording: !!recorder || rec.starting,
      capable: canRecordMeetings() },
    (starId, channelId) => useStarsStore.getState().details[starId]?.channels?.find((c) => c.id === channelId)?.name,
  );
  if (room) void rec.start(event.star_id, event.channel_id, room, event.booking_id);
});

// Закрывают вкладку во время записи — браузер переспросит (хвост иначе пропадёт).
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (event) => {
    if (!recorder) return;
    event.preventDefault();
    event.returnValue = "";
  });
}

/** Кто ведёт запись в моей комнате (ключ «комната:человек»), чтобы сигнал звучал один раз. */
let heardRecording: string | null = null;
let heardPaused = false;

function recordingInMyRoom(): { key: string; paused: boolean } | null {
  const voice = useVoiceStore.getState();
  if (voice.status !== "connected" || !voice.starId || !voice.channelId) return null;
  const presence = useStarsStore.getState().details[voice.starId]?.voice?.[voice.channelId] ?? [];
  const recorder = presence.find((p) => p.recording);
  return recorder ? { key: `${voice.channelId}:${recorder.user_id}`, paused: !!recorder.recording_paused_at } : null;
}

/** Я всё ещё в той комнате, где шла запись (а не вышел из неё сам). */
function stillIn(key: string): boolean {
  const voice = useVoiceStore.getState();
  return voice.status === "connected" && key.startsWith(`${voice.channelId}:`);
}

function checkRecordingSound() {
  const now = recordingInMyRoom();
  const key = now?.key ?? null;
  if (key && key !== heardRecording) void playStarSound("recordOn");
  else if (!key && heardRecording && stillIn(heardRecording)) void playStarSound("recordOff");
  // Ту же запись поставили на паузу или продолжили.
  else if (key && now!.paused !== heardPaused) void playStarSound(now!.paused ? "recordOff" : "recordOn");
  heardRecording = key;
  heardPaused = !!now?.paused;
}

useStarsStore.subscribe(checkRecordingSound);

/** Сервер уже показывал «Идёт запись» у меня — значит, пропажа флага значит, что запись остановили. */
let sawMyFlag = false;
/** Пауза моей записи, какой её последний раз показывал сервер: следуем только за её сменой. */
let serverPaused: boolean | null = null;

// Модератор остановил мою запись: флаг пропал из присутствия. Сразу отдаём кусок — сервер
// ответит, что запись остановлена, и она закончится у меня тоже (не ждём 10 секунд). Если флаг
// пропал по другой причине (перезапуск сервера), кусок просто примут.
function watchMyFlag() {
  const active = useRecordingStore.getState().active;
  const myId = useAuthStore.getState().user?.id;
  if (!recorder || !active || !myId) {
    sawMyFlag = false;
    serverPaused = null;
    return;
  }
  const presence = useStarsStore.getState().details[active.starId]?.voice?.[active.channelId];
  const mine = presence?.find((p) => p.user_id === myId);
  if (mine?.recording) {
    sawMyFlag = true;
    // Паузу поставил или снял модератор (или я — с другой вкладки): делаем так же.
    const paused = !!mine.recording_paused_at;
    if (serverPaused !== null && paused !== serverPaused && paused !== active.paused) {
      recorder.setPaused(paused);
      useRecordingStore.setState({ active: { ...active, paused } });
    }
    serverPaused = paused;
  } else if (sawMyFlag && mine) {
    sawMyFlag = false;
    recorder.ping();
  }
}

// Флаг обычно приходит раньше, чем запись у меня считается начатой, — смотрим и тогда.
useStarsStore.subscribe(watchMyFlag);
useRecordingStore.subscribe(watchMyFlag);
useVoiceStore.subscribe(checkRecordingSound);
