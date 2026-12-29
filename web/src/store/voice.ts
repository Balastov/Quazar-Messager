/**
 * Голос на Планетах (Созвездие) через медиасервер LiveKit.
 *
 * Микрофон проходит через то же шумоподавление RNNoise, что и в звонках.
 * Одновременно можно быть только на одной Планете и не в личном звонке.
 *
 * Показ экрана: на Планете показывает не больше одного человека. Токен LiveKit разрешает
 * публиковать только микрофон; право на экран выдаёт бэкенд (POST …/screen) и отзывает,
 * когда показ закончен — тогда LiveKit сам снимает трек.
 *
 * Камера: по умолчанию выключена; включают все, кто может говорить, в комнате — до 9 камер.
 * Как и с экраном, право на камеру выдаёт бэкенд (POST …/camera) и отзывает — когда её
 * выключили сами, модератор или комнату перевели в «Только слушать».
 *
 * Планета «Только слушать»: микрофон не открываем вообще (браузер его даже не запрашивает),
 * сервер и не пустит. Режим могут переключить на ходу — тогда микрофон освобождаем или
 * возвращаем выключенным.
 *
 * Громкость собеседников — отдельно для микрофонов (calls/peerVolume).
 * Звук демонстрации управляется личными настройками screenAudio независимо от голосов.
 */
import { isBlockedIn, useBlocksStore } from "./blocks";
import type {
  LocalTrack,
  LocalTrackPublication,
  Participant,
  RemoteTrack,
  Room,
  Track,
} from "livekit-client";
import { create } from "zustand";
import axios from "axios";
import { starsApi } from "../api/stars";
import {
  getNoiseSuppressionPref,
  isNoiseSuppressionSupported,
  NoiseSuppressedMic,
  preloadNoiseSuppression,
  setBrowserNoiseSuppression,
  setNoiseSuppressionPref,
} from "../calls/noiseSuppression";
import { applyIosRoute, applyOutput, getMicrophone, getPreferredOutput } from "../calls/devices";
import {
  Amplifier,
  clampVolume,
  closeAmplifiers,
  loadPeerVolumes,
  needsAmplifier,
  resumeAmplifiers,
  savePeerVolumes,
  type PeerVolumes,
} from "../calls/peerVolume";
import { useCallStore } from "./call";
import { roomWords, type RoomWords } from "../components/constellation/words";
import { playStarSound } from "../sounds/starSounds";
import { startConnectionLostTone } from "../notifications/sound";
import { SpeakingMonitor } from "../voice/speaking";
import { socket } from "../ws/socket";
import { hotkey, isTyping, loadVoiceKeys, saveVoiceKeys, type VoiceKeyPrefs } from "../voice/keys";
import { captureScreen, NO_CAPTURE_WITH_AUDIO, noScreenAudioText, SCREEN_AUDIO_BITRATE, screenQuality, type ScreenMode } from "../calls/screenCapture";
import { useScreenAudio, screenAudioVolume } from "./screenAudio";
import { setPresenting } from "../notifications/presenting";
import { MIC_BACK, MIC_LOST, micNeedsSwitch, serial } from "../calls/micWatch";
import { cameraErrorText } from "../calls/cameraErrors";
import { playMicSound } from "../sounds/micSounds";
export { cameraErrorText } from "../calls/cameraErrors";

export type VoiceStatus = "idle" | "connecting" | "connected" | "reconnecting";

export interface VoicePeer {
  userId: string;
  name: string;
  isLocal: boolean;
  speaking: boolean;
  micOn: boolean;
  screenSharing: boolean;
  cameraOn: boolean;
}

/** Видео с камеры участника. */
export interface VoiceCamera {
  userId: string;
  isLocal: boolean;
  track: Track;
}

/** Видео показа экрана, которое сейчас есть в комнате. */
export interface VoiceScreen {
  userId: string;
  isLocal: boolean;
  track: Track;
  hasAudio?: boolean;
}

interface VoiceState {
  status: VoiceStatus;
  starId: string | null;
  channelId: string | null;
  peers: VoicePeer[];
  micOn: boolean;
  /** Микрофон недоступен — можно только слушать. */
  micUnavailable: boolean;
  /** Почему микрофон недоступен и что сделать (показывается на экране Планеты). */
  micError: string | null;
  /** Модератор выключил микрофон. */
  serverMuted: boolean;
  /** Планета «Только слушать»: микрофон не используется. */
  listenOnly: boolean;
  /** Треки показа экрана в комнате (обычно один). */
  screens: VoiceScreen[];
  /** Чьи показы я отключил в этой комнате, без влияния на других участников. */
  hiddenScreens: string[];
  /** Я показываю экран. */
  sharingScreen: boolean;
  /** Выбираем экран / занимаем слот. */
  screenStarting: boolean;
  screenAudioAvailable: boolean;
  screenAudioSharing: boolean;
  /** Камеры в комнате (и моя тоже). */
  cameras: VoiceCamera[];
  /** Моя камера включена. */
  cameraOn: boolean;
  /** Включаем камеру: спрашиваем браузер и занимаем место. */
  cameraStarting: boolean;
  noiseSuppression: boolean;
  noiseActive: boolean;
  /** Громкость собеседников по userId (нет записи — 100 %). */
  volumes: PeerVolumes;
  /** Звук собеседников выключен (и мой микрофон тоже, как в Discord). */
  deafened: boolean;
  /** Моя рука поднята (серверу о ней говорит voice/hands.ts). */
  handUp: boolean;
  /** Рация и её клавиша (настройки устройства). */
  keys: VoiceKeyPrefs;
  /** Рация: клавиша сейчас зажата — говорю. */
  pttActive: boolean;
  /** Браузер не дал включить звук без нажатия. */
  needsAudioUnlock: boolean;
  error: string | null;
  notice: string | null;
  /** Комната «По приглашениям» не пустила — нужно постучаться. */
  locked: { starId: string; channelId: string } | null;

  join: (starId: string, channelId: string) => Promise<void>;
  leave: () => Promise<void>;
  toggleMic: () => Promise<void>;
  /** Ещё раз попросить микрофон, не выходя с Планеты. */
  retryMic: () => Promise<void>;
  /** Выбрали другой микрофон — подменяем отправляемый трек на ходу. */
  switchMicrophone: () => Promise<void>;
  /** Микрофон выдернули или вставили: если нужно — берём заново, не трогая mute. */
  recoverMicrophone: () => Promise<void>;
  /** Выбрали другой динамик — переводим звук собеседников. */
  applyOutput: () => Promise<void>;
  toggleNoise: () => Promise<void>;
  /** detail — чётко (текст, документы), motion — плавно (игры, видео). */
  startScreenShare: (mode?: ScreenMode, shareAudio?: boolean) => Promise<void>;
  setScreenAudioSharing: (enabled: boolean) => Promise<void>;
  /** Показ идёт без звука: выбрать источник заново, уже со звуком. */
  addScreenAudio: () => Promise<void>;
  toggleDeafen: () => Promise<void>;
  setHand: (up: boolean) => void;
  setVoiceKeys: (prefs: VoiceKeyPrefs) => Promise<void>;
  stopScreenShare: () => Promise<void>;
  setScreenVisible: (userId: string, visible: boolean) => void;
  /** Включить или выключить свою камеру. */
  toggleCamera: () => Promise<void>;
  unlockAudio: () => Promise<void>;
  /** Рация: клавиша нажата / отпущена. */
  setPtt: (down: boolean) => Promise<void>;
  /** 0…2: громкость одного собеседника, запоминается на устройстве. */
  setPeerVolume: (userId: string, volume: number) => void;
  dismissNotice: () => void;
}

interface Mic {
  raw: MediaStreamTrack;
  denoiser: NoiseSuppressedMic | null;
  publication: LocalTrackPublication | null;
}

type LiveKit = typeof import("livekit-client");

/** enum TrackSource протокола LiveKit — в permissions.canPublishSources приходят числа. */
const PROTO_SOURCE = { camera: 1, microphone: 2, screen_share: 3 } as const;

/** Та же проверка, что делает LiveKit перед публикацией (hasPermissionsToPublish). */
function canPublishSource(p: Participant, source: keyof typeof PROTO_SOURCE): boolean {
  const perms = p.permissions;
  if (!perms) return source === "microphone";
  const sources = (perms.canPublishSources ?? []) as unknown as number[];
  return perms.canPublish && (sources.length === 0 || sources.includes(PROTO_SOURCE[source]));
}

/** Показ экрана есть только в десктопных браузерах. */
export function canShareScreen(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;
}

/** Почему не удалось начать показ экрана. null — человек сам закрыл выбор экрана. */
export function screenErrorText(err: unknown, withAudio = false): string | null {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : "";
  if (name === "NotAllowedError" && /system/i.test(message)) {
    return (
      "Система не дала браузеру записывать экран. На Mac: Системные настройки → " +
      "Конфиденциальность и безопасность → Запись экрана и системного звука → включите ваш " +
      "браузер и перезапустите его."
    );
  }
  if (name === "NotAllowedError" || name === "AbortError") return null;
  if (name === "NotReadableError") return withAudio ? NO_CAPTURE_WITH_AUDIO : "Не удалось захватить экран — попробуйте выбрать другое окно";
  return "Не удалось начать показ экрана. Попробуйте ещё раз.";
}


/** Библиотека LiveKit (~600 КБ) грузится только при входе на Планету. */
let lk: LiveKit | null = null;
let room: Room | null = null;
let mic: Mic | null = null;
/** Отписка от стора Созвездия (следим за режимом «Только слушать» текущей Планеты). */
let unwatchPlanet: (() => void) | null = null;
/** Сами останавливаем показ — не пишем «остановил модератор». */
let stoppingScreen = false;
/** Качество идущего показа — чтобы добавить звук, не меняя картинку. */
let screenMode: ScreenMode = "detail";
const SCREEN_AUDIO_PUBLISH = { dtx: false, audioPreset: { maxBitrate: SCREEN_AUDIO_BITRATE }, forceStereo: true };
/** Сами выключаем камеру — не пишем «выключил модератор». */
let stoppingCamera = false;
/** Мы сами вышли — не показываем «связь прервалась». */
let leavingOnPurpose = false;
export type { ScreenMode } from "../calls/screenCapture";

/** Микрофон был включён до «оглушения» — вернуть, когда звук включат обратно. */
let micBeforeDeafen = false;

/** Кто говорит — меряем в браузере (сервер сообщает со сглаживанием, заметно позже). */
let speakingMonitor: SpeakingMonitor | null = null;

/** Звук собеседника, который сейчас играет: по sid трека. */
interface PlayedAudio {
  userId: string;
  screen: boolean;
  track: RemoteTrack;
  elements: HTMLMediaElement[];
  /** Громкость не 100 % там, где элемент сам так не умеет. */
  amp: Amplifier | null;
}
const played = new Map<string, PlayedAudio>();

function audioContainer(): HTMLElement {
  let el = document.getElementById("quazar-voice-audio");
  if (!el) {
    el = document.createElement("div");
    el.id = "quazar-voice-audio";
    el.style.display = "none";
    document.body.appendChild(el);
  }
  return el;
}

/**
 * Какой звук мы задали каждому элементу собеседника. Его могут снять в обход нас: LiveKit
 * в startAudio (на iPhone — при каждом возврате в приложение) снимает muted со всех своих
 * элементов. Тогда «Выключить звук» и громкость 0 переставали действовать. Возвращаем сразу.
 */
const wanted = new WeakMap<HTMLMediaElement, { volume: number; muted: boolean }>();
const guarded = new WeakSet<HTMLMediaElement>();

function enforce(el: HTMLMediaElement) {
  const want = wanted.get(el);
  if (!want) return;
  if (el.muted !== want.muted) el.muted = want.muted;
  // На iPhone громкость элемента только для чтения — не гоняем событие по кругу.
  if (el.volume !== want.volume) {
    try {
      el.volume = want.volume;
    } catch {
      // ignore
    }
  }
}

function setElement(el: HTMLMediaElement, volume: number, muted: boolean) {
  wanted.set(el, { volume, muted });
  if (!guarded.has(el) && typeof el.addEventListener === "function") {
    guarded.add(el);
    el.addEventListener("volumechange", () => enforce(el));
    el.addEventListener("play", () => enforce(el));
  }
  el.volume = volume;
  el.muted = muted;
}

/** Все элементы, через которые играет дорожка: наши и те, что LiveKit держит у себя. */
function elementsOf(audio: PlayedAudio): HTMLMediaElement[] {
  const attached = (audio.track as { attachedElements?: HTMLMediaElement[] }).attachedElements;
  return [...new Set([...audio.elements, ...(Array.isArray(attached) ? attached : [])])];
}

/** Выставляет громкость. false — усилитель не заиграл без нажатия. */
async function applyVolume(audio: PlayedAudio, volume: number): Promise<boolean> {
  const amplified = volume > 0 && needsAmplifier(volume);
  // LiveKit помнит этот уровень и при повторном запуске audio после разблокировки.
  (audio.track as RemoteTrack & { setVolume?: (value: number) => void }).setVolume?.(amplified ? 0 : volume);
  if (amplified) {
    audio.amp ??= new Amplifier(audio.track.mediaStreamTrack, audioContainer());
    audio.amp.setVolume(volume);
    // Исходный элемент играет беззвучно: без него Chrome не отдаёт звук в WebAudio.
    for (const el of elementsOf(audio)) setElement(el, 0, true);
    return audio.amp.play();
  }
  audio.amp?.close();
  audio.amp = null;
  for (const el of elementsOf(audio)) setElement(el, volume, volume === 0);
  return true;
}

/** Убирает всё, через что играла дорожка: элементы и усилитель. */
function releaseAudio(audio: PlayedAudio) {
  audio.amp?.close();
  audio.amp = null;
  for (const el of audio.elements) {
    wanted.delete(el);
    el.muted = true;
    el.remove();
  }
}

function attachAudio(track: RemoteTrack, userId: string, volume: number, screen = false): Promise<boolean> {
  if (track.kind !== "audio" || !track.sid) return Promise.resolve(true);
  // Та же дорожка пришла ещё раз (переподписка, переподключение): прежние элемент и усилитель
  // иначе остались бы играть сами по себе — мимо громкости и «Выключить звук».
  const previous = played.get(track.sid);
  if (previous) releaseAudio(previous);
  const elements = track.attach();
  const list = (Array.isArray(elements) ? elements : [elements]) as HTMLMediaElement[];
  for (const el of list) {
    audioContainer().appendChild(el);
    void applyOutput(el);
  }
  const audio: PlayedAudio = { userId, screen, track, elements: list, amp: null };
  played.set(track.sid, audio);
  return applyVolume(audio, volume);
}

function detachAudio(track: RemoteTrack) {
  // LiveKit мог уже отсоединить элементы сам (замена дорожки) — тогда detach() пуст,
  // и убираем то, что запомнили при подключении.
  track.detach().forEach((el) => el.remove());
  if (!track.sid) return;
  const audio = played.get(track.sid);
  if (!audio || audio.track !== track) return;
  releaseAudio(audio);
  played.delete(track.sid);
}

/** Элементы звука, которые не принадлежат ни одному собеседнику, — глушим и убираем. */
function removeStrayAudio() {
  const box = document.getElementById("quazar-voice-audio");
  if (!box || typeof box.querySelectorAll !== "function") return;
  const owned = new Set<HTMLMediaElement>();
  for (const audio of played.values()) {
    for (const el of elementsOf(audio)) owned.add(el);
    if (audio.amp) owned.add(audio.amp.output);
  }
  box.querySelectorAll("audio").forEach((el) => {
    if (owned.has(el)) return;
    el.muted = true;
    el.srcObject = null;
    el.remove();
  });
}

function peerOf(p: Participant, isLocal: boolean): VoicePeer {
  return {
    userId: p.identity,
    name: p.name || p.identity,
    isLocal,
    // Есть своя дорожка микрофона — свой замер; нет (например, только звук экрана) — сервер.
    speaking: speakingMonitor?.measures(p.identity)
      ? speakingMonitor.isSpeaking(p.identity)
      : p.isSpeaking,
    micOn: p.isMicrophoneEnabled,
    screenSharing: p.isScreenShareEnabled,
    cameraOn: p.isCameraEnabled,
  };
}

let beforeLeave: (() => Promise<void>) | null = null;
const BEFORE_LEAVE_MS = 8000;

/** Что сделать перед выходом из комнаты (запись встречи — остановить и дослать). */
export function setBeforeLeave(fn: (() => Promise<void>) | null): void {
  beforeLeave = fn;
}

/** Для записи встречи: что сейчас звучит в комнате (мой микрофон, собеседники, звук показа экрана)
 *  и какие экраны показывают. Пусто — не в комнате. */
export function roomMediaForRecording(): { audio: MediaStreamTrack[]; screens: MediaStreamTrack[] } {
  if (!room) return { audio: [], screens: [] };
  const audio: MediaStreamTrack[] = [];
  // Выключенный микрофон LiveKit глушит сам (трек остаётся) — в записи тишина, как и у собеседников.
  if (mic) audio.push(mic.denoiser?.track ?? mic.raw);
  for (const played_ of played.values()) audio.push(played_.track.mediaStreamTrack);
  for (const track of localScreenTracks(room)) {
    if (track.kind === "audio") audio.push(track.mediaStreamTrack);
  }
  const screens = useVoiceStore.getState().screens.map((screen) => screen.track.mediaStreamTrack);
  return { audio: audio.filter((track) => track.readyState === "live"), screens };
}

/** Моя опубликованная камера. */
function localCameraTrack(r: Room): LocalTrack | null {
  for (const pub of r.localParticipant.trackPublications.values()) {
    if (pub.track && pub.source === "camera") return pub.track;
  }
  return null;
}

/** Захваченные треки экрана, которые мы публикуем (видео и, если дали, звук). */
function localScreenTracks(r: Room): LocalTrack[] {
  const out: LocalTrack[] = [];
  for (const pub of r.localParticipant.trackPublications.values()) {
    if (pub.track && (pub.source === "screen_share" || pub.source === "screen_share_audio")) {
      out.push(pub.track);
    }
  }
  return out;
}

/** Понятная причина, почему не удалось взять микрофон, и что с этим сделать. */
export function micErrorText(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return (
        "Браузер не дал доступ к микрофону. Разрешите его: значок слева от адреса сайта → " +
        "«Микрофон» → «Разрешить». На Mac проверьте ещё: Системные настройки → " +
        "Конфиденциальность и безопасность → Микрофон → включите ваш браузер."
      );
    case "NotFoundError":
    case "OverconstrainedError":
      return "Микрофон не найден. Подключите гарнитуру или проверьте, что микрофон включён в системе.";
    case "NotReadableError":
    case "AbortError":
      return (
        "Микрофон занят другой программой (Zoom, Телемост, другая вкладка с звонком). " +
        "Закройте её и нажмите «Включить микрофон»."
      );
    default: {
      const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
      return `Не удалось включить микрофон${detail}. Нажмите «Включить микрофон», чтобы попробовать ещё раз.`;
    }
  }
}

function apiError(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const detail = err.response?.data?.detail;
    if (typeof detail === "string") return detail;
  }
  if (err instanceof DOMException && err.name === "NotAllowedError") {
    return "Нет доступа к микрофону — разрешите его в настройках браузера";
  }
  return fallback;
}

type StarsStore = typeof import("./stars").useStarsStore;

/** Стор Созвездия — динамически: иначе цикл импортов (stars → auth → voice). */
async function starsStore(): Promise<StarsStore> {
  return (await import("./stars")).useStarsStore;
}

let words: RoomWords | null = null;
/** Переходим на другую Планету — звук выхода не играем, будет звук входа. */
let switchingPlace = false;
/** Чтобы несколько человек, вошедших разом, не дали какофонию. */
let lastPeerSound = 0;

function peerSound(event: "peerJoin" | "peerLeave") {
  const now = Date.now();
  if (now - lastPeerSound < 700) return;
  lastPeerSound = now;
  void playStarSound(event);
}

/** Формулировки текущей Планеты/Комнаты (тип Звезды и название — из стора Созвездия). */
async function wordsFor(starId: string, channelId: string): Promise<RoomWords> {
  const detail = (await starsStore()).getState().details[starId];
  const name = detail?.channels.find((c) => c.id === channelId)?.name ?? "";
  return roomWords(detail?.kind, name);
}

function planetListenOnly(stars: StarsStore, starId: string, channelId: string): boolean {
  const channel = stars.getState().details[starId]?.channels.find((c) => c.id === channelId);
  return !!channel?.listen_only;
}

async function releaseMic() {
  if (!mic) return;
  mic.denoiser?.close();
  mic.raw.stop();
  mic = null;
}

export const useVoiceStore = create<VoiceState>((set, get) => {
  function syncPeers() {
    if (!room) {
      set({ peers: [] });
      return;
    }
    const local = peerOf(room.localParticipant, true);
    const remote = [...room.remoteParticipants.values()].map((p) => peerOf(p, false));
    const screens: VoiceScreen[] = [];
    const localScreen = room.localParticipant.getTrackPublication(lk!.Track.Source.ScreenShare);
    const localAudio = room.localParticipant.getTrackPublication(lk!.Track.Source.ScreenShareAudio);
    if (localScreen?.track) {
      screens.push({ userId: room.localParticipant.identity, isLocal: true, track: localScreen.track,
        hasAudio: !!localAudio?.track && !localAudio.isMuted });
    }
    for (const p of room.remoteParticipants.values()) {
      const pub = p.getTrackPublication(lk!.Track.Source.ScreenShare);
      const audio = p.getTrackPublication(lk!.Track.Source.ScreenShareAudio);
      if (pub?.track) screens.push({ userId: p.identity, isLocal: false, track: pub.track,
        hasAudio: !!audio?.track && !audio.isMuted });
    }
    const cameras: VoiceCamera[] = [];
    for (const p of [room.localParticipant, ...room.remoteParticipants.values()]) {
      const pub = p.getTrackPublication(lk!.Track.Source.Camera);
      if (pub?.track && !pub.isMuted) {
        cameras.push({ userId: p.identity, isLocal: p === room.localParticipant, track: pub.track });
      }
    }
    set({
      peers: [local, ...remote.sort((a, b) => a.name.localeCompare(b.name, "ru"))],
      micOn: local.micOn,
      screens,
      cameras,
      cameraOn: !!localCameraTrack(room),
      sharingScreen: !!localScreen?.track,
      screenAudioAvailable: !!localAudio?.track,
      screenAudioSharing: !!localAudio?.track && !localAudio.isMuted,
    });
  }

  /** Право на экран или камеру приходит от LiveKit чуть позже ответа бэкенда — ждём его. */
  function waitForPermission(r: Room, source: "screen_share" | "camera"): Promise<void> {
    if (canPublishSource(r.localParticipant, source)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        r.off(lk!.RoomEvent.ParticipantPermissionsChanged, onChange);
        reject(new Error(`${source} permission timeout`));
      }, 5000);
      function onChange() {
        if (!canPublishSource(r.localParticipant, source)) return;
        clearTimeout(timer);
        r.off(lk!.RoomEvent.ParticipantPermissionsChanged, onChange);
        resolve();
      }
      r.on(lk!.RoomEvent.ParticipantPermissionsChanged, onChange);
    });
  }

  /** Показ закончился (сами, кнопкой браузера или модератор): гасим захват, отпускаем слот. */
  function onLocalUnpublished(pub: LocalTrackPublication) {
    if (pub.source === "camera") {
      // Камеру выключили (сами, модератор или «Только слушать»): гасим её и отпускаем место.
      pub.track?.stop();
      const { starId, channelId } = get();
      if (starId && channelId) void starsApi.stopCamera(starId, channelId).catch(() => {});
      return;
    }
    if (pub.source !== "screen_share" && pub.source !== "screen_share_audio") return;
    pub.track?.stop();
    if (pub.source !== "screen_share" || !room) return;
    if (room.state === "connected") void playStarSound("screenOff");
    const r = room;
    // Звук экрана без картинки не нужен.
    for (const track of localScreenTracks(r)) void r.localParticipant.unpublishTrack(track);
    const { starId, channelId } = get();
    if (starId && channelId) void starsApi.stopScreen(starId, channelId).catch(() => {});
  }

  async function publishMic(r: Room) {
    if (!mic) return;
    const track = mic.denoiser?.track ?? mic.raw;
    mic.publication = await r.localParticipant.publishTrack(track, {
      source: lk!.Track.Source.Microphone,
      name: "microphone",
      dtx: true,
    });
  }

  /** Микрофонные дорожки в комнате, которые сейчас звучат: userId → дорожка. */
  function micTracks(r: Room): Map<string, MediaStreamTrack> {
    const out = new Map<string, MediaStreamTrack>();
    const participants = [r.localParticipant, ...r.remoteParticipants.values()];
    for (const p of participants) {
      const pub = p.getTrackPublication(lk!.Track.Source.Microphone);
      const track = pub?.track?.mediaStreamTrack;
      if (track && !pub.isMuted) out.set(p.identity, track);
    }
    return out;
  }

  async function cleanup(notice: string | null = null) {
    const r = room;
    room = null;
    speakingMonitor?.stop();
    speakingMonitor = null;
    unwatchPlanet?.();
    unwatchPlanet = null;
    if (r) {
      r.removeAllListeners();
      const screenTracks = localScreenTracks(r);
      const camera = localCameraTrack(r);
      await r.disconnect().catch(() => {});
      // stopLocalTrackOnUnpublish: false — захват экрана и камеру гасим сами.
      screenTracks.forEach((t) => t.stop());
      camera?.stop();
    }
    for (const audio of played.values()) releaseAudio(audio);
    played.clear();
    removeStrayAudio();
    closeAmplifiers();
    await releaseMic();
    set({
      status: "idle",
      starId: null,
      channelId: null,
      peers: [],
      micOn: false,
      micUnavailable: false,
      micError: null,
      serverMuted: false,
      listenOnly: false,
      screens: [],
      hiddenScreens: [],
      sharingScreen: false,
      screenStarting: false,
      screenAudioAvailable: false,
      screenAudioSharing: false,
      cameras: [],
      cameraOn: false,
      cameraStarting: false,
      noiseActive: false,
      needsAudioUnlock: false,
      deafened: false,
      handUp: false,
      pttActive: false,
      ...(notice ? { notice } : {}),
    });
  }

  /** RNNoise выдаёт тишину или аудио остановилось — переключаемся на обычный микрофон. */
  function watchDenoiser(denoiser: NoiseSuppressedMic) {
    denoiser.onFailed = (reason) => {
      if (!mic || mic.denoiser !== denoiser) return;
      // Микрофон выдернули — это не сбой шумоподавления: его вернёт recoverMicrophone.
      if (mic.raw.readyState === "ended") return;
      void mic.publication?.audioTrack?.replaceTrack(mic.raw, true);
      void setBrowserNoiseSuppression(mic.raw, true);
      denoiser.close();
      mic.denoiser = null;
      set({
        noiseActive: false,
        ...(reason === "silent"
          ? {
              notice:
                "Шумоподавление не заработало на этом устройстве — включён обычный микрофон, вас слышно",
            }
          : {}),
      });
    };
  }

  /** Микрофон физически отключили — ищем другой или ждём, пока его вставят обратно. */
  function watchMicrophone(raw: MediaStreamTrack) {
    raw.addEventListener("ended", () => {
      if (mic?.raw === raw) void get().recoverMicrophone();
    }, { once: true });
  }

  /** Подменяет отправляемый микрофон, сохраняя публикацию (и mute). Возвращает ошибку или null. */
  async function replaceMic(r: Room): Promise<unknown> {
    const old = mic;
    if (!old) return null;
    try {
      const next = await openMicrophone();
      if (room !== r || mic !== old) {
        next.denoiser?.close();
        next.raw.stop();
        return null;
      }
      const track = next.denoiser?.track ?? next.raw;
      await old.publication?.audioTrack?.replaceTrack(track, true);
      if (next.denoiser) watchDenoiser(next.denoiser);
      mic = { raw: next.raw, denoiser: next.denoiser, publication: old.publication };
      watchMicrophone(next.raw);
      old.denoiser?.close();
      old.raw.stop();
      set({ noiseActive: !!next.denoiser, micError: null });
      return null;
    } catch (err) {
      return err;
    }
  }

  /** Микрофон (выбранный или системный) и, если можно, RNNoise поверх него. */
  async function openMicrophone(): Promise<{ raw: MediaStreamTrack; denoiser: NoiseSuppressedMic | null }> {
    const wantDenoiser = get().noiseSuppression && isNoiseSuppressionSupported();
    const stream = await getMicrophone({
      echoCancellation: true,
      autoGainControl: true,
      noiseSuppression: !wantDenoiser,
    });
    const raw = stream.getAudioTracks()[0];
    if (!raw) throw new DOMException("no audio track", "NotFoundError");
    const denoiser = wantDenoiser ? await NoiseSuppressedMic.create(raw) : null;
    if (wantDenoiser && !denoiser) await setBrowserNoiseSuppression(raw, true);
    return { raw, denoiser };
  }

  /** Берёт микрофон (через RNNoise, если можно) и публикует его. Ошибку объясняет на экране. */
  async function acquireMic(r: Room, { startMuted = false } = {}) {
    try {
      const { raw, denoiser } = await openMicrophone();
      if (room !== r) {
        denoiser?.close();
        raw.stop();
        return;
      }
      mic = { raw, denoiser, publication: null };
      watchMicrophone(raw);
      if (denoiser) watchDenoiser(denoiser);
      await publishMic(r);
      if (startMuted) await mic?.publication?.mute();
      set({ noiseActive: !!denoiser, micUnavailable: false, micError: null });
    } catch (err) {
      console.error("Planet microphone failed", err);
      await releaseMic();
      set({ micUnavailable: true, micError: micErrorText(err) });
    }
  }

  let acquiringAfterListenOnly = false;

  /** Режим «Только слушать» включили или выключили, пока мы на Планете. */
  async function applyListenOnly(r: Room, listenOnly: boolean) {
    if (room !== r) return;
    set({ listenOnly });
    if (listenOnly) {
      // Сервер снимет трек сам; мы освобождаем устройство — гаснет индикатор микрофона.
      await releaseMic();
      set({ micUnavailable: false, micError: null, noiseActive: false, serverMuted: false });
      syncPeers();
      return;
    }
    await restoreMicAfterListenOnly(r);
  }

  /** Режим выключили: как только сервер разрешит, берём микрофон — выключенным. */
  async function restoreMicAfterListenOnly(r: Room) {
    if (room !== r || get().listenOnly || mic || acquiringAfterListenOnly) return;
    if (!canPublishSource(r.localParticipant, "microphone")) return;
    acquiringAfterListenOnly = true;
    try {
      await acquireMic(r, { startMuted: true });
    } finally {
      acquiringAfterListenOnly = false;
    }
    syncPeers();
  }

  /** Громкость собеседника с учётом «оглушения» и блокировки в Планетах/Комнатах (тогда — ни голоса, ни звука экрана). */
  function volumeOf(userId: string, screen = false): number {
    return get().deafened || isBlockedIn(userId, "rooms") ? 0 : screen ? screenAudioVolume(userId) : (get().volumes[userId] ?? 1);
  }

  /** Громкость всем, кто сейчас звучит (после разблокировки звука LiveKit снимает mute). */
  async function applyVolumes() {
    removeStrayAudio();
    const results = await Promise.all(
      [...played.values()].map((audio) => applyVolume(audio, volumeOf(audio.userId, audio.screen)))
    );
    if (results.includes(false)) set({ needsAudioUnlock: true });
  }

  useBlocksStore.subscribe((state, previous) => {
    if (state.byUser !== previous.byUser) void applyVolumes();
  });

  useScreenAudio.subscribe((state, previous) => {
    if (state.enabled !== previous.enabled || state.volume !== previous.volume || state.bySharer !== previous.bySharer) {
      void applyVolumes();
    }
  });

  function wire(r: Room, { RoomEvent, DisconnectReason }: LiveKit) {
    r.on(RoomEvent.ParticipantConnected, () => {
      peerSound("peerJoin");
      syncPeers();
    })
      .on(RoomEvent.ParticipantDisconnected, () => {
        // При нашем собственном отключении LiveKit «отключает» и всех остальных — молчим.
        if (room === r && r.state === "connected") peerSound("peerLeave");
        syncPeers();
      })
      .on(RoomEvent.ActiveSpeakersChanged, syncPeers)
      .on(RoomEvent.ParticipantNameChanged, syncPeers)
      .on(RoomEvent.TrackMuted, syncPeers)
      .on(RoomEvent.TrackUnmuted, syncPeers)
      .on(RoomEvent.LocalTrackPublished, syncPeers)
      .on(RoomEvent.LocalTrackUnpublished, (pub) => {
        onLocalUnpublished(pub);
        syncPeers();
      })
      .on(RoomEvent.TrackPublished, (pub, participant) => {
        if (pub.source === "screen_share" && room === r && r.state === "connected") void playStarSound("screenOn");
        if (get().hiddenScreens.includes(participant.identity) &&
            (pub.source === "screen_share" || pub.source === "screen_share_audio")) pub.setSubscribed(false);
        syncPeers();
      })
      .on(RoomEvent.TrackUnpublished, (pub) => {
        if (pub.source === "screen_share" && room === r && r.state === "connected") void playStarSound("screenOff");
        syncPeers();
      })
      .on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
        const screen = _pub.source === "screen_share_audio" || track.source === "screen_share_audio";
        void attachAudio(track, participant.identity, volumeOf(participant.identity, screen), screen).then((ok) => {
          if (!ok && room === r) set({ needsAudioUnlock: true });
        });
        syncPeers();
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        detachAudio(track);
        syncPeers();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        set({ needsAudioUnlock: !r.canPlaybackAudio });
        void applyVolumes();
      })
      .on(RoomEvent.Reconnecting, () => set({ status: "reconnecting" }))
      .on(RoomEvent.Reconnected, () => {
        set({ status: "connected" });
        for (const userId of get().hiddenScreens) {
          const participant = r.remoteParticipants.get(userId);
          participant?.getTrackPublication(lk!.Track.Source.ScreenShare)?.setSubscribed(false);
          participant?.getTrackPublication(lk!.Track.Source.ScreenShareAudio)?.setSubscribed(false);
        }
        syncPeers();
      })
      .on(RoomEvent.ParticipantPermissionsChanged, (_prev, participant) => {
        if (participant !== r.localParticipant) return;
        const micAllowed = canPublishSource(participant, "microphone");
        // В «Только слушать» микрофона нет ни у кого — это не мьют модератором.
        set({ serverMuted: !micAllowed && !get().listenOnly });
        if (micAllowed && !mic) void restoreMicAfterListenOnly(r);
        // Модератор вернул микрофон — публикуем его снова (выключенным, включит сам человек).
        if (micAllowed && mic && !mic.publication) {
          void publishMic(r)
            .then(() => mic?.publication?.mute())
            .then(syncPeers);
        }
        if (!micAllowed && mic) mic.publication = null;
        // Право на экран отозвали, а мы его не останавливали — это модератор.
        // Трек LiveKit снимет сам; на всякий случай снимаем и мы.
        if (!canPublishSource(participant, "screen_share") && !stoppingScreen) {
          const screenTracks = localScreenTracks(r);
          if (screenTracks.length) {
            set({ notice: "Модератор остановил ваш показ экрана" });
            for (const track of screenTracks) void r.localParticipant.unpublishTrack(track);
          }
        }
        // Право на камеру отозвали: модератор или комнату перевели в «Только слушать».
        const camera = localCameraTrack(r);
        if (camera && !canPublishSource(participant, "camera") && !stoppingCamera && !get().cameraStarting) {
          if (!get().listenOnly) set({ notice: "Модератор выключил вашу камеру" });
          void r.localParticipant.unpublishTrack(camera);
        }
        syncPeers();
      })
      .on(RoomEvent.Disconnected, (reason) => {
        if (room !== r) return;
        let notice: string | null = null;
        if (!leavingOnPurpose) {
          void playStarSound("leave");
          const w = words ?? roomWords(undefined, "");
          if (reason === DisconnectReason.PARTICIPANT_REMOVED) notice = w.removed;
          else if (reason === DisconnectReason.ROOM_DELETED) notice = w.closed;
          else if (reason === DisconnectReason.DUPLICATE_IDENTITY) notice = w.otherDevice;
          else notice = w.lost;
        }
        void cleanup(notice);
      });
  }

  return {
    status: "idle",
    starId: null,
    channelId: null,
    peers: [],
    micOn: false,
    micUnavailable: false,
    micError: null,
    serverMuted: false,
    listenOnly: false,
    screens: [],
    hiddenScreens: [],
    sharingScreen: false,
    screenStarting: false,
    screenAudioAvailable: false,
    screenAudioSharing: false,
    cameras: [],
    cameraOn: false,
    cameraStarting: false,
    noiseSuppression: getNoiseSuppressionPref(),
    noiseActive: false,
    volumes: loadPeerVolumes(),
    deafened: false,
    handUp: false,
    keys: loadVoiceKeys(),
    pttActive: false,
    needsAudioUnlock: false,
    error: null,
    notice: null,
    locked: null,

    join: async (starId, channelId) => {
      const { status, channelId: current } = get();
      if (current === channelId && status !== "idle") return;
      const callPhase = useCallStore.getState().phase;
      if (callPhase !== "idle" && callPhase !== "ended") {
        set({ error: "Сначала завершите звонок" });
        return;
      }
      if (status !== "idle") {
        switchingPlace = true;
        try {
          await get().leave();
        } finally {
          switchingPlace = false;
        }
      }

      set({ status: "connecting", starId, channelId, error: null, notice: null, locked: null });
      const roomText = await wordsFor(starId, channelId);
      words = roomText;
      applyIosRoute(); // iPhone: «у уха» или громкая связь — до того, как пойдёт звук
      const wantDenoiser = get().noiseSuppression && isNoiseSuppressionSupported();
      if (wantDenoiser) void preloadNoiseSuppression().catch(() => {});

      let r: Room;
      try {
        lk ??= await import("livekit-client");
      } catch {
        await cleanup();
        set({ error: "Не удалось загрузить модуль голосовой связи. Проверьте интернет." });
        return;
      }
      r = new lk.Room({
        // Показ экрана: зрителю приходит слой качества по размеру окна, ненужные слои
        // у показывающего выключаются.
        adaptiveStream: true,
        dynacast: true,
        disconnectOnPageLeave: true,
        // Когда модератор выключает микрофон, сервер снимает трек с публикации. Трек не
        // останавливаем: его вернут, а освобождаем микрофон сами при выходе (releaseMic).
        stopLocalTrackOnUnpublish: false,
      });
      leavingOnPurpose = false;
      try {
        const { url, token } = await starsApi.joinPlanet(starId, channelId);
        room = r;
        wire(r, lk);
        speakingMonitor = new SpeakingMonitor(() => micTracks(r), syncPeers);
        speakingMonitor.start();
        await r.connect(url, token);
      } catch (err) {
        await cleanup();
        if (axios.isAxiosError(err) && err.response?.status === 423) {
          set({ locked: { starId, channelId } });
          return;
        }
        set({ error: apiError(err, roomText.failed) });
        return;
      }

      // «Только слушать» — микрофон не трогаем вовсе. Следим, не переключат ли режим.
      const stars = await starsStore();
      const listenOnly = planetListenOnly(stars, starId, channelId);
      set({ listenOnly });
      unwatchPlanet = stars.subscribe((st) => {
        const next = !!st.details[starId]?.channels.find((c) => c.id === channelId)?.listen_only;
        if (next !== get().listenOnly) void applyListenOnly(r, next);
      });

      // Микрофон. Если его нет или не разрешили — остаёмся слушать, причину покажем на экране.
      // В режиме рации — выключенным, пока не зажмут клавишу.
      if (!listenOnly) await acquireMic(r, { startMuted: get().keys.ptt || get().deafened });

      await r.startAudio().catch(() => {});
      set({ status: "connected", needsAudioUnlock: !r.canPlaybackAudio });
      await applyVolumes();
      syncPeers();
      void playStarSound("enter");
    },

    leave: async () => {
      // Сначала дописать запись встречи (последние секунды), потом выходить — но не держать долго.
      if (beforeLeave && get().status !== "idle") {
        await Promise.race([beforeLeave().catch(() => {}), new Promise((done) => setTimeout(done, BEFORE_LEAVE_MS))]);
      }
      leavingOnPurpose = true;
      if (!switchingPlace && get().status !== "idle") void playStarSound("leave");
      await cleanup();
    },

    toggleMic: async () => {
      const publication = mic?.publication;
      if (!publication || get().serverMuted) return;
      // Звук сразу на нажатие, не дожидаясь сервера: выкл — ля, вкл — ля октавой выше.
      playMicSound(publication.isMuted);
      if (publication.isMuted) {
        // Включили микрофон, будучи «оглушённым», — возвращаем и звук.
        if (get().deafened) {
          set({ deafened: false });
          await applyVolumes();
        }
        await publication.unmute();
      } else await publication.mute();
      syncPeers();
    },

    switchMicrophone: async () => {
      const r = room;
      if (!r || get().status === "idle" || get().listenOnly) return;
      if (!mic) {
        // Микрофона не было (не разрешили) — пробуем взять выбранный.
        await acquireMic(r);
        syncPeers();
        return;
      }
      const err = await replaceMic(r);
      if (err) set({ notice: micErrorText(err) });
      syncPeers();
    },

    recoverMicrophone: serial(async () => {
      const r = room;
      if (!r || get().status === "idle" || get().listenOnly) return;
      if (!mic) {
        // Микрофона не было (не нашли при входе) — вдруг его как раз подключили.
        if (get().micUnavailable) {
          await acquireMic(r);
          syncPeers();
        }
        return;
      }
      const lostTrack = mic.raw;
      if (!(await micNeedsSwitch(lostTrack))) return;
      const lost = lostTrack.readyState === "ended" || lostTrack.muted;
      const err = await replaceMic(r);
      if (room !== r) return;
      if (err) {
        // Другого микрофона нет — ждём, пока подключат: с Планеты не выкидываем.
        if (lost && get().notice !== MIC_LOST) set({ notice: MIC_LOST });
      } else if (get().notice === MIC_LOST) {
        set({ notice: MIC_BACK });
      }
      syncPeers();
    }),

    applyOutput: async () => {
      const deviceId = getPreferredOutput();
      for (const audio of played.values()) {
        for (const el of audio.elements) await applyOutput(el, deviceId);
        if (audio.amp) await applyOutput(audio.amp.output, deviceId);
      }
      await room?.switchActiveDevice("audiooutput", deviceId || "default").catch(() => {});
    },

    retryMic: async () => {
      const r = room;
      if (!r || get().status === "idle" || mic || get().listenOnly) return;
      set({ micError: null });
      await acquireMic(r);
      syncPeers();
    },

    toggleNoise: async () => {
      const next = !get().noiseSuppression;
      setNoiseSuppressionPref(next);
      set({ noiseSuppression: next });
      if (!mic) return;
      if (mic.denoiser) {
        mic.denoiser.setEnabled(next);
        await setBrowserNoiseSuppression(mic.raw, !next);
        set({ noiseActive: next });
        return;
      }
      if (!next) return;
      // Включили на ходу: подключаем RNNoise и подменяем отправляемый трек.
      const denoiser = await NoiseSuppressedMic.create(mic.raw);
      if (!denoiser || !mic) {
        denoiser?.close();
        return;
      }
      await setBrowserNoiseSuppression(mic.raw, false);
      mic.denoiser = denoiser;
      watchDenoiser(denoiser);
      await mic.publication?.audioTrack?.replaceTrack(denoiser.track, true);
      set({ noiseActive: true });
    },

    startScreenShare: async (mode = "detail", shareAudio = useScreenAudio.getState().shareAudio) => {
      const r = room;
      const { starId, channelId, status, sharingScreen, screenStarting } = get();
      if (!r || !lk || !starId || !channelId || status !== "connected") return;
      if (sharingScreen || screenStarting) return;
      set({ screenStarting: true });
      screenMode = mode;

      // Сначала выбор экрана: браузер разрешает его только сразу после нажатия кнопки.
      let tracks: MediaStreamTrack[];
      try {
        const stream = await captureScreen(shareAudio, mode);
        tracks = stream.getTracks();
      } catch (err) {
        if (room !== r) return;
        set({ screenStarting: false });
        const text = screenErrorText(err, shareAudio);
        if (text) set({ notice: text });
        return;
      }

      const published: MediaStreamTrack[] = [];
      try {
        if (room !== r) throw new Error("left the planet");
        await starsApi.startScreen(starId, channelId);
        await waitForPermission(r, "screen_share");
        if (room !== r) throw new Error("left the planet");
        for (const track of tracks) {
          await r.localParticipant.publishTrack(track, {
            source: track.kind === "audio" ? lk.Track.Source.ScreenShareAudio : lk.Track.Source.ScreenShare,
            ...(track.kind === "audio" ? SCREEN_AUDIO_PUBLISH : { dtx: true }),
            screenShareEncoding:
              mode === "ultra"
                ? { maxBitrate: screenQuality("ultra").maxBitrate, maxFramerate: screenQuality("ultra").fps }
                : (mode === "motion" ? lk.ScreenSharePresets.h1080fps30 : lk.ScreenSharePresets.h1080fps15).encoding,
            // Текст на экране важнее плавности.
            // Текст — держим чёткость; игры — держим плавность.
            degradationPreference: mode === "detail" ? "maintain-resolution" : "maintain-framerate",
          });
          published.push(track);
        }
        if (shareAudio && !tracks.some((track) => track.kind === "audio")) set({ notice: noScreenAudioText() });
        if (published.some((track) => track.kind === "video")) void playStarSound("screenOn");
      } catch (err) {
        stoppingScreen = true;
        for (const track of published) await r.localParticipant.unpublishTrack(track).catch(() => {});
        stoppingScreen = false;
        tracks.forEach((t) => t.stop());
        if (room === r) {
          void starsApi.stopScreen(starId, channelId).catch(() => {});
          set({ notice: apiError(err, "Не удалось начать показ экрана. Попробуйте ещё раз.") });
        }
      }
      if (room === r) { set({ screenStarting: false }); syncPeers(); }
    },

    // Выключенный посреди показа звук — только про этот показ: следующий снова начнётся со звуком.
    setScreenAudioSharing: async (enabled) => {
      const publication = room?.localParticipant.getTrackPublication(lk!.Track.Source.ScreenShareAudio);
      if (!publication?.track) return;
      if (enabled) await publication.unmute();
      else await publication.mute();
      syncPeers();
    },

    addScreenAudio: async () => {
      const r = room;
      if (!r || !lk || !get().sharingScreen || get().screenAudioAvailable || get().screenStarting) return;
      set({ screenStarting: true });
      let stream: MediaStream | null = null;
      try {
        // Источник выбирают заново: отдельно от картинки звук экрана не дают. Прежний показ идёт до самой замены.
        stream = await captureScreen(true, screenMode);
        const audio = stream.getAudioTracks()[0];
        const picture = localScreenTracks(r).find((track) => track.kind === "video");
        if (room !== r || !picture) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (!audio) {
          stream.getTracks().forEach((track) => track.stop());
          set({ notice: noScreenAudioText() });
          return;
        }
        await r.localParticipant.publishTrack(audio, { source: lk.Track.Source.ScreenShareAudio, ...SCREEN_AUDIO_PUBLISH });
        const old = picture.mediaStreamTrack;
        await picture.replaceTrack(stream.getVideoTracks()[0], true);
        old.stop();
      } catch (err) {
        stream?.getTracks().forEach((track) => track.stop());
        const text = room === r ? screenErrorText(err, true) : null;
        if (text) set({ notice: text });
      } finally {
        if (room === r) { set({ screenStarting: false }); syncPeers(); }
      }
    },

    stopScreenShare: async () => {
      const r = room;
      if (!r) return;
      stoppingScreen = true;
      try {
        // Слот освобождает onLocalUnpublished (там же гасится захват).
        for (const track of localScreenTracks(r)) {
          await r.localParticipant.unpublishTrack(track).catch(() => {});
        }
      } finally {
        stoppingScreen = false;
      }
      syncPeers();
    },

    setScreenVisible: (userId, visible) => {
      const r = room;
      if (!r || r.localParticipant.identity === userId) return;
      const participant = r.remoteParticipants.get(userId);
      if (!participant) return;
      const hidden = new Set(get().hiddenScreens);
      if (visible) hidden.delete(userId);
      else hidden.add(userId);
      set({ hiddenScreens: [...hidden] });
      participant.getTrackPublication(lk!.Track.Source.ScreenShare)?.setSubscribed(visible);
      participant.getTrackPublication(lk!.Track.Source.ScreenShareAudio)?.setSubscribed(visible);
      syncPeers();
    },

    toggleCamera: async () => {
      const r = room;
      const { starId, channelId, status, cameraStarting, listenOnly } = get();
      if (!r || !lk || !starId || !channelId || status !== "connected" || cameraStarting) return;
      const current = localCameraTrack(r);
      if (current) {
        stoppingCamera = true;
        try {
          // Место освобождает onLocalUnpublished (там же гасится камера).
          await r.localParticipant.unpublishTrack(current).catch(() => {});
        } finally {
          stoppingCamera = false;
        }
        syncPeers();
        return;
      }
      if (listenOnly) return;
      set({ cameraStarting: true });

      // Сначала камера: если браузер её не даст, место в комнате не занимаем.
      let track: MediaStreamTrack;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } },
        });
        track = stream.getVideoTracks()[0];
      } catch (err) {
        if (room === r) set({ cameraStarting: false, notice: cameraErrorText(err) });
        return;
      }

      try {
        if (room !== r) throw new Error("left the planet");
        await starsApi.startCamera(starId, channelId);
        await waitForPermission(r, "camera");
        if (room !== r) throw new Error("left the planet");
        const publication = await r.localParticipant.publishTrack(track, {
          source: lk.Track.Source.Camera,
          name: "camera",
          // Три слоя: плитке в сетке приходит маленький, развёрнутому видео — 720p.
          simulcast: true,
          videoEncoding: lk.VideoPresets.h720.encoding,
          videoSimulcastLayers: [lk.VideoPresets.h180, lk.VideoPresets.h360],
        });
        // Камеру выдернули или система её отобрала — выключаем, как будто нажали кнопку.
        track.addEventListener("ended", () => {
          if (room === r && publication.track && localCameraTrack(r) === publication.track) void get().toggleCamera();
        });
      } catch (err) {
        track.stop();
        if (room === r) {
          void starsApi.stopCamera(starId, channelId).catch(() => {});
          set({ notice: apiError(err, "Не удалось включить камеру. Попробуйте ещё раз.") });
        }
      }
      if (room === r) {
        set({ cameraStarting: false });
        syncPeers();
      }
    },

    unlockAudio: async () => {
      // Усилители — первыми, пока нажатие ещё считается свежим.
      const amps = [...played.values()].map((audio) => audio.amp?.play());
      await resumeAmplifiers();
      await room?.startAudio().catch(() => {});
      await Promise.all(amps);
      set({ needsAudioUnlock: room ? !room.canPlaybackAudio : false });
      await applyVolumes();
    },

    toggleDeafen: async () => {
      const deafened = !get().deafened;
      set({ deafened });
      // Звук гасим сразу, не дожидаясь микрофона: его выключение может задержаться или упасть.
      const sound = applyVolumes();
      const publication = mic?.publication;
      if (publication && !get().serverMuted) {
        if (deafened) {
          micBeforeDeafen = !publication.isMuted;
          if (micBeforeDeafen) await publication.mute();
        } else if (micBeforeDeafen && !get().keys.ptt) {
          await publication.unmute();
        }
      }
      await sound;
      syncPeers();
    },

    setHand: (up) => {
      if (get().handUp === up || (up && get().status !== "connected")) return;
      // Себе — сразу на нажатие, остальным — когда узнают от сервера.
      if (up) void playStarSound("hand");
      set({ handUp: up });
    },

    setVoiceKeys: async (keys) => {
      saveVoiceKeys(keys);
      set({ keys, pttActive: false });
      // Включили рацию — микрофон выключается до нажатия клавиши.
      const publication = mic?.publication;
      if (keys.ptt && publication && !publication.isMuted) await publication.mute();
      syncPeers();
    },

    setPtt: async (down) => {
      const { keys, status, serverMuted, deafened, pttActive } = get();
      if (!keys.ptt || status !== "connected" || serverMuted || deafened || down === pttActive) return;
      const publication = mic?.publication;
      if (!publication) return;
      set({ pttActive: down });
      if (down) await publication.unmute();
      else await publication.mute();
      syncPeers();
    },

    setPeerVolume: (userId, volume) => {
      const v = clampVolume(volume);
      const volumes = { ...get().volumes };
      if (v === 1) delete volumes[userId];
      else volumes[userId] = v;
      savePeerVolumes(volumes);
      set({ volumes });
      for (const audio of played.values()) {
        if (audio.userId !== userId || audio.screen) continue;
        void applyVolume(audio, volumeOf(userId)).then((ok) => {
          if (!ok) set({ needsAudioUnlock: true });
        });
      }
    },

    dismissNotice: () => set({ notice: null, error: null, locked: null }),
  };
});

useVoiceStore.subscribe((st) => setPresenting("room", st.sharingScreen));

// Пропала связь с комнатой: если LiveKit не вернул её за пару секунд — мягкие сигналы, как в
// звонке, чтобы человек не говорил в пустоту. Связь вернулась — сигналы стихают и звучит «вход».
const ROOM_LOST_DELAY_MS = 2000;
let roomLostTimer: ReturnType<typeof setTimeout> | null = null;
let stopRoomLostTone: (() => void) | null = null;

useVoiceStore.subscribe((st, prev) => {
  if (st.status === prev.status) return;
  if (st.status === "reconnecting") {
    roomLostTimer ??= setTimeout(() => {
      roomLostTimer = null;
      if (useVoiceStore.getState().status === "reconnecting") stopRoomLostTone = startConnectionLostTone();
    }, ROOM_LOST_DELAY_MS);
    return;
  }
  if (roomLostTimer) clearTimeout(roomLostTimer);
  roomLostTimer = null;
  const wasLost = !!stopRoomLostTone;
  stopRoomLostTone?.();
  stopRoomLostTone = null;
  if (wasLost && st.status === "connected") void playStarSound("enter");
});

// Рация и горячие клавиши — пока вкладка в фокусе (глобальных клавиш браузер сайтам не даёт).
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    const voice = useVoiceStore.getState();
    if (voice.status !== "connected") return;
    const action = hotkey(e, voice.keys);
    if (action) {
      e.preventDefault();
      if (action === "deafen") void voice.toggleDeafen();
      else if (!voice.keys.ptt) void voice.toggleMic();
      return;
    }
    if (voice.keys.ptt && e.code === voice.keys.pttKey && !e.repeat && !isTyping(e.target)) {
      e.preventDefault();
      void voice.setPtt(true);
    }
  });
  window.addEventListener("keyup", (e) => {
    const voice = useVoiceStore.getState();
    if (voice.keys.ptt && e.code === voice.keys.pttKey) void voice.setPtt(false);
  });
  // Ушли из вкладки с зажатой клавишей — keyup не придёт.
  window.addEventListener("blur", () => void useVoiceStore.getState().setPtt(false));

  // Звуковая панель: кто-то на моей Планете нажал звук — играет у меня (не через микрофон).
  socket.on((event) => {
    if (event.type !== "star_sound") return;
    const voice = useVoiceStore.getState();
    if (voice.status !== "connected" || voice.channelId !== event.channel_id || voice.deafened) return;
    const audio = new Audio(event.url);
    audio.volume = 0.6;
    void applyOutput(audio).then(() => audio.play()).catch(() => {});
  });
}
