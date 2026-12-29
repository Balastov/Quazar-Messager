import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { RecordingAlert, RecordingClock, recordingAlertOff, turnRecordingAlertOff } from "../components/constellation/RecordingAlert";
import axios from "axios";
import type { LocalTrack, Participant, RemoteAudioTrack, Room, Track } from "livekit-client";
import { http } from "../api/client";
import { rememberGuestLink } from "../api/stars";
import { useAuthStore } from "../store/auth";
import { compareNames } from "../utils/profile";
import ScreenStages from "../components/constellation/ScreenStages";
import ScreenAudioControls, { ShareScreenAudioToggle } from "../components/ScreenAudioControls";
import ScreenShareDialog from "../components/ScreenShareDialog";
import { captureScreen, noScreenAudioText, type ScreenMode } from "../calls/screenCapture";
import { canShareScreen, screenErrorText } from "../store/voice";
import { addAudioToScreen, canPublishSource, localScreenTracks, publishScreen, unpublishScreen, waitForPermission } from "../voice/roomScreen";
import { screenAudioVolume, useScreenAudio } from "../store/screenAudio";
import PeerVideo from "../components/constellation/PeerVideo";
import { cameraErrorText } from "../calls/cameraErrors";
import { IconStarHeadphones, IconStarHeadphonesOff, IconStarMic, IconStarMicOff } from "../components/icons";
import c from "../components/constellation/Constellation.module.css";
import s from "./GuestPage.module.css";
import QuazarMark from "../components/brand/QuazarMark";
import { playMicSound } from "../sounds/micSounds";
import { playStarSound } from "../sounds/starSounds";
import { Hand, MonitorUp, MonitorX } from "lucide-react";
import { createPortal } from "react-dom";
import Mark from "../components/constellation/Mark";
import { screenLimit } from "../components/constellation/rules";
import HandMark from "../components/constellation/HandMark";
import { LongTalk } from "../voice/longTalk";

interface GuestInfo {
  star_name: string;
  room_name: string;
  expires_at: string;
  listen_only: boolean;
}

interface GuestJoin {
  url: string;
  token: string;
  room: string;
  identity: string;
  room_name: string;
  star_name: string;
  /** Ключ гостя: им он включает и выключает свою камеру. */
  secret: string;
}

interface Person {
  id: string;
  name: string;
  speaking: boolean;
  micOn: boolean;
  me: boolean;
  /** Видео с камеры, если она включена. */
  camera: Track | null;
}

/** Опубликованная камера участника (своя или чужая, на которую подписались). */
function cameraOf(p: Participant): Track | null {
  for (const pub of p.trackPublications.values()) {
    if (pub.source === "camera" && pub.track && !pub.isMuted) return pub.track;
  }
  return null;
}

interface GuestScreen {
  userId: string;
  name: string;
  track: Track | null;
  hasAudio: boolean;
  /** Мой показ: идёт ли его звук (дорожку можно выключить, не прерывая картинку). */
  mine: boolean;
  audioOn: boolean;
}

const NAME_KEY = "quazar-guest-name";

/** Запись встречи в комнате: сервер пишет в метаданные комнаты, кто записывает и с какого момента. */
export interface GuestRecording {
  by: string | null;
  since: string | null;
  /** На паузе с этого момента (null — пишется). */
  pausedAt: string | null;
  /** Сколько миллисекунд запись стояла на паузе раньше. */
  pausedMs: number;
}

export function roomRecording(metadata: string | undefined): GuestRecording | null {
  try {
    const meta = JSON.parse(metadata || "{}");
    if (!meta.recording) return null;
    return {
      by: typeof meta.recording_by === "string" ? meta.recording_by : null,
      since: typeof meta.recording_since === "string" ? meta.recording_since : null,
      pausedAt: meta.recording_paused && typeof meta.recording_paused_at === "string" ? meta.recording_paused_at : null,
      pausedMs: typeof meta.recording_paused_ms === "number" ? meta.recording_paused_ms : 0,
    };
  } catch {
    return null;
  }
}

/** Кто поднял руку: identity из метаданных комнаты. */
export function roomHands(metadata: string | undefined): string[] {
  try {
    const { hands } = JSON.parse(metadata || "{}");
    return Array.isArray(hands) ? hands.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function errorText(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err) && typeof err.response?.data?.detail === "string") return err.response.data.detail;
  return fallback;
}

function people(room: Room): Person[] {
  const all: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()];
  return all.map((p) => ({
    id: p.identity,
    name: p.name || "Участник",
    speaking: p.isSpeaking,
    micOn: p.isMicrophoneEnabled,
    me: p === room.localParticipant,
    camera: cameraOf(p),
  })).sort((a, b) => compareNames(a.name, b.name));
}

/**
 * «Показать экран» — то же окно и те же правила, что у участников. Окно в портале: стекло карточки
 * создаёт свой слой; из показа на весь экран — внутри него, иначе окна не видно.
 */
function GuestScreenButton({ sharing, busy, full, others, onStart, onStop }: {
  sharing: boolean; busy: boolean; full: boolean; others: string;
  onStart: (mode: ScreenMode, shareAudio: boolean) => void; onStop: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (sharing) {
    return <button type="button" className={s.secondary} aria-pressed onClick={onStop}>
      <Mark icon={MonitorX} size={18} /> Остановить показ экрана
    </button>;
  }
  return <>
    <button type="button" className={s.secondary} disabled={busy || full} onClick={() => setOpen(true)}>
      <Mark icon={MonitorUp} size={18} /> {busy ? "Выбираем экран…" : "Показать экран"}
    </button>
    {full && <p className={s.hint}>Экраны показывают {others} — одновременно можно не больше двух.</p>}
    {open && createPortal(<ScreenShareDialog onStart={onStart} onClose={() => setOpen(false)} />,
      document.fullscreenElement ?? document.body)}
  </>;
}

/**
 * Гость по ссылке: без аккаунта, только эта комната. Видит, кто внутри и кто говорит,
 * смотрит демонстрацию экрана и показывает свой, может выключить микрофон и выйти.
 * Больше ничего из Звезды гостю не видно.
 *
 * Вошли в аккаунт Quazar — ссылка открывается в приложении: Комната появится там под вашим
 * именем, пока ссылка действует.
 */
export default function GuestPage() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const signedIn = useAuthStore((st) => !!st.token);
  const [info, setInfo] = useState<GuestInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem(NAME_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [state, setState] = useState<"form" | "joining" | "in" | "left">("form");
  const [list, setList] = useState<Person[]>([]);
  const [micOn, setMicOn] = useState(false);
  const [needsUnlock, setNeedsUnlock] = useState(false);
  // «Не слышать никого»: голоса и звук показов — в ноль, свой микрофон выключен (остальные слышат друг друга).
  const [deafened, setDeafened] = useState(false);
  const deafenedRef = useRef(false);
  const micBeforeDeafen = useRef(false);
  // Показы экрана: в рабочей Комнате их может быть два.
  const [screens, setScreens] = useState<GuestScreen[]>([]);
  // Кто-то из участников записывает встречу (метаданные комнаты LiveKit).
  const [recording, setRecording] = useState<GuestRecording | null>(null);
  // Окно «Ведётся запись разговора» уже закрыли для этой записи (кто:с какого времени).
  const [recordingSeen, setRecordingSeen] = useState<string | null>(null);
  // Поднятые руки: чужие — из метаданных комнаты, своя — сразу по нажатию.
  const [hands, setHands] = useState<string[]>([]);
  const handsSeen = useRef<string[] | null>(null);
  const [handUp, setHandUp] = useState(false);
  const roomRef = useRef<Room | null>(null);
  const audioRef = useRef<HTMLDivElement>(null);
  // Аудиоплееры: для звука показа — чей это показ (своя громкость у каждого), для голоса — null.
  const audioTracks = useRef(new Map<RemoteAudioTrack, string | null>());
  const attemptRef = useRef(0);
  // Камера гостя: кто он в комнате и его ключ (из ответа на вход), идёт ли включение.
  const meRef = useRef<{ identity: string; secret: string } | null>(null);
  const lkRef = useRef<typeof import("livekit-client") | null>(null);
  const stoppingCamera = useRef(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  // Показ экрана гостя: качество (чтобы добавить звук, не меняя картинку) и идёт ли выбор источника.
  const screenMode = useRef<ScreenMode>("detail");
  const stoppingScreen = useRef(false);
  const [screenBusy, setScreenBusy] = useState(false);
  const syncRef = useRef(() => {});
  // Развёрнутое видео: чьё.
  const [bigCamera, setBigCamera] = useState<string | null>(null);

  const clearAudio = () => {
    for (const track of audioTracks.current.keys()) track.detach().forEach((el) => el.remove());
    audioTracks.current.clear();
  };

  useEffect(() => {
    let active = true;
    setInfo(null); setError(null); setState("form"); setScreens([]); setList([]);
    http
      .get<GuestInfo>(`/guest/${encodeURIComponent(code)}`)
      .then((r) => { if (active) setInfo(r.data); })
      .catch((err) => { if (active) setError(errorText(err, "Ссылка не открывается")); });
    return () => { active = false; };
  }, [code]);

  // С аккаунтом — сразу в приложение: там ссылку «примут» и покажут Комнату.
  const openInApp = () => {
    rememberGuestLink(code);
    navigate(signedIn ? "/" : "/auth", { replace: true });
  };
  useEffect(() => {
    if (signedIn && info) openInApp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, info]);

  useEffect(() => () => {
    attemptRef.current++;
    const room = roomRef.current;
    roomRef.current = null;
    clearAudio();
    void room?.disconnect();
  }, [code]);

  /** Громкость плеера: при «не слышать» — 0, иначе голос 1, показ — по своей настройке. */
  const volumeOf = (sharer: string | null) =>
    deafenedRef.current ? 0 : sharer === null ? 1 : screenAudioVolume(sharer || undefined);

  /** voices — заодно и голоса (только когда переключили «не слышать»). */
  const applyVolumes = (voices = false) => {
    for (const [track, sharer] of audioTracks.current) {
      if (sharer !== null || voices) track.setVolume(volumeOf(sharer));
    }
  };

  useEffect(() => useScreenAudio.subscribe(() => applyVolumes()), []);

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    const attempt = ++attemptRef.current;
    setError(null);
    setState("joining");
    try {
      localStorage.setItem(NAME_KEY, clean);
    } catch {
      // ignore
    }
    try {
      const { data } = await http.post<GuestJoin>(`/guest/${encodeURIComponent(code)}/join`, { name: clean });
      const lk = await import("livekit-client");
      if (attempt !== attemptRef.current) return;
      lkRef.current = lk;
      meRef.current = { identity: data.identity, secret: data.secret };
      const room = new lk.Room({ adaptiveStream: true, dynacast: true, disconnectOnPageLeave: true });
      roomRef.current = room;
      const sync = syncRef.current = () => {
        if (roomRef.current !== room) return;
        setList(people(room));
        setMicOn(room.localParticipant.isMicrophoneEnabled);
        setRecording((prev) => {
          const next = roomRecording(room.metadata);
          return prev && next && prev.by === next.by && prev.since === next.since ? prev : next;
        });
        const raised = roomHands(room.metadata).filter((id) => id !== data.identity);
        // О руках, поднятых до входа, не сигналим.
        if (handsSeen.current && !deafenedRef.current && raised.some((id) => !handsSeen.current!.includes(id))) void playStarSound("hand");
        if (room.state === "connected") handsSeen.current = raised;
        setHands((prev) => (prev.join() === raised.join() ? prev : raised));
        setScreens([room.localParticipant, ...room.remoteParticipants.values()].flatMap((sharer) => {
          const video = sharer.getTrackPublication(lk.Track.Source.ScreenShare);
          const audio = sharer.getTrackPublication(lk.Track.Source.ScreenShareAudio);
          return video ? [{ userId: sharer.identity, name: sharer.name || "Участник",
            track: video.track ?? null, hasAudio: !!audio?.track && (sharer === room.localParticipant || !audio.isMuted),
            mine: sharer === room.localParticipant, audioOn: !!audio?.track && !audio.isMuted }] : [];
        }));
      };
      room
        .on(lk.RoomEvent.ParticipantConnected, sync)
        .on(lk.RoomEvent.ParticipantDisconnected, sync)
        .on(lk.RoomEvent.ActiveSpeakersChanged, sync)
        .on(lk.RoomEvent.TrackMuted, sync)
        .on(lk.RoomEvent.TrackUnmuted, sync)
        .on(lk.RoomEvent.LocalTrackPublished, sync)
        .on(lk.RoomEvent.LocalTrackUnpublished, sync)
        .on(lk.RoomEvent.TrackPublished, sync)
        .on(lk.RoomEvent.TrackUnpublished, sync)
        .on(lk.RoomEvent.ParticipantNameChanged, sync)
        .on(lk.RoomEvent.Reconnected, sync)
        .on(lk.RoomEvent.RoomMetadataChanged, sync)
        .on(lk.RoomEvent.LocalTrackUnpublished, (pub) => {
          // Камеру сняли (сами, модератор или «Только слушать») — место в комнате освобождаем.
          if (pub.source === "camera") void cameraRequest(false).catch(() => {});
          // Показ закончили (сами, кнопкой браузера или модератор): гасим захват, звук без картинки не нужен.
          if (pub.source === "screen_share" || pub.source === "screen_share_audio") pub.track?.stop();
          if (pub.source === "screen_share" && roomRef.current === room) {
            if (room.state === "connected") void playStarSound("screenOff");
            void unpublishScreen(room);
            void screenRequest(false).catch(() => {});
          }
        })
        .on(lk.RoomEvent.ParticipantPermissionsChanged, (_prev, participant) => {
          if (participant !== room.localParticipant) return;
          if (localScreenTracks(room).length && !stoppingScreen.current && !canPublishSource(room.localParticipant, "screen_share")) {
            setError("Модератор остановил ваш показ экрана");
            void unpublishScreen(room).then(sync);
          }
          if (stoppingCamera.current) return;
          const camera = cameraOf(room.localParticipant);
          if (camera && !canPublishSource(room.localParticipant, "camera")) {
            setError("Модератор выключил вашу камеру");
            void room.localParticipant.unpublishTrack(camera as LocalTrack).then(sync);
          }
        })
        .on(lk.RoomEvent.TrackSubscribed, (track, publication, participant) => {
          if (roomRef.current !== room) return;
          if (track.kind === "audio") {
            const audio = track as RemoteAudioTrack;
            if (!audioTracks.current.has(audio)) {
              const isScreen = publication.source === lk.Track.Source.ScreenShareAudio || track.source === lk.Track.Source.ScreenShareAudio;
              const sharer = isScreen ? (participant?.identity ?? "") : null;
              audioTracks.current.set(audio, sharer);
              audioRef.current?.appendChild(audio.attach());
              // После attach: LiveKit переносит на новый элемент только ненулевую громкость,
              // и при «не слышать» новый собеседник звучал бы на полную.
              if (sharer !== null || deafenedRef.current) audio.setVolume(volumeOf(sharer));
            }
          }
          sync();
        })
        .on(lk.RoomEvent.TrackUnsubscribed, (track) => {
          // Видео и его DOM-узел принадлежат ScreenStage; здесь освобождаем только аудиоплееры.
          if (track.kind === "audio") {
            track.detach().forEach((el) => el.remove());
            audioTracks.current.delete(track as RemoteAudioTrack);
          }
          sync();
        })
        .on(lk.RoomEvent.AudioPlaybackStatusChanged, () => {
          if (roomRef.current === room) setNeedsUnlock(!room.canPlaybackAudio);
        })
        .on(lk.RoomEvent.Disconnected, () => {
          if (roomRef.current !== room) return;
          roomRef.current = null;
          clearAudio();
          meRef.current = null;
          handsSeen.current = null;
          setHands([]); setHandUp(false);
          deafenedRef.current = false;
          setScreens([]); setList([]); setMicOn(false); setNeedsUnlock(false); setCameraBusy(false); setScreenBusy(false); setDeafened(false); setState("left");
        });
      await room.connect(data.url, data.token);
      if (attempt !== attemptRef.current || roomRef.current !== room) return;
      if (!info?.listen_only) {
        await room.localParticipant.setMicrophoneEnabled(true).catch(() => {
          setError("Микрофон не включился — вас не слышно, но вы слышите всех");
        });
      }
      await room.startAudio().catch(() => {});
      if (attempt !== attemptRef.current || roomRef.current !== room) return;
      setNeedsUnlock(!room.canPlaybackAudio);
      setState("in");
      sync();
    } catch (err) {
      if (attempt !== attemptRef.current) return;
      const room = roomRef.current;
      roomRef.current = null;
      clearAudio();
      void room?.disconnect();
      setScreens([]);
      setState("form");
      setError(errorText(err, "Не удалось войти — попробуйте ещё раз"));
    }
  };

  const setDeafen = (on: boolean) => {
    deafenedRef.current = on;
    setDeafened(on);
    applyVolumes(true);
  };

  const toggleMic = async () => {
    const room = roomRef.current;
    if (!room) return;
    const enable = !room.localParticipant.isMicrophoneEnabled;
    playMicSound(enable);
    // Включили микрофон, никого не слыша, — возвращаем и звук.
    if (enable && deafenedRef.current) setDeafen(false);
    await room.localParticipant.setMicrophoneEnabled(enable).catch(() => {});
    if (roomRef.current !== room) return;
    setMicOn(room.localParticipant.isMicrophoneEnabled);
    setList(people(room));
  };

  const toggleDeafen = async () => {
    const room = roomRef.current;
    if (!room) return;
    const on = !deafenedRef.current;
    setDeafen(on);
    if (!info?.listen_only) {
      if (on) {
        micBeforeDeafen.current = room.localParticipant.isMicrophoneEnabled;
        if (micBeforeDeafen.current) await room.localParticipant.setMicrophoneEnabled(false).catch(() => {});
      } else if (micBeforeDeafen.current) {
        await room.localParticipant.setMicrophoneEnabled(true).catch(() => {});
      }
    }
    if (roomRef.current !== room) return;
    setMicOn(room.localParticipant.isMicrophoneEnabled);
    setList(people(room));
  };

  // Участники Звезды видят у гостя выключенные микрофон и динамики. Входят с включёнными — об этом молчим.
  const quietSent = useRef("");
  useEffect(() => {
    if (state !== "in") { quietSent.current = ""; return; }
    const quiet = { mic_off: !info?.listen_only && !micOn, sound_off: deafened };
    const key = `${quiet.mic_off}:${quiet.sound_off}`;
    if (key === (quietSent.current || "false:false")) return;
    const timer = setTimeout(() => {
      if (!meRef.current) return;
      quietSent.current = key;
      void http.put(`/guest/${encodeURIComponent(code)}/quiet`, { ...meRef.current, ...quiet }).catch(() => {});
    }, 400);
    return () => clearTimeout(timer);
  }, [state, micOn, deafened, info?.listen_only, code]);

  const raiseHand = (up: boolean) => {
    const me = meRef.current;
    if (!me) return;
    setHandUp(up);
    if (up) void playStarSound("hand");
    http.put(`/guest/${encodeURIComponent(code)}/hand`, { ...me, up }).catch((err) => {
      if (meRef.current !== me) return;
      setHandUp(!up);
      setError(errorText(err, up ? "Не удалось поднять руку. Попробуйте ещё раз." : "Не удалось опустить руку. Попробуйте ещё раз."));
    });
  };

  // Заговорил и говорит — рука опускается сама.
  const lowerHand = useRef(() => {});
  lowerHand.current = () => raiseHand(false);
  const talk = useRef<LongTalk | null>(null);
  const talking = handUp && list.some((p) => p.me && p.speaking && p.micOn);
  useEffect(() => {
    talk.current ??= new LongTalk(() => lowerHand.current());
    if (handUp) talk.current.update(talking);
    else talk.current.reset();
  }, [handUp, talking]);
  useEffect(() => () => talk.current?.reset(), []);

  const leave = async () => {
    await roomRef.current?.disconnect();
  };

  const cameraRequest = (on: boolean) => {
    const me = meRef.current;
    if (!me) return Promise.resolve();
    return http.post(`/guest/${encodeURIComponent(code)}/camera`, { ...me, on });
  };

  const refresh = (room: Room) => {
    if (roomRef.current === room) setList(people(room));
  };

  const toggleCamera = async () => {
    const room = roomRef.current;
    const lk = lkRef.current;
    if (!room || !lk || cameraBusy) return;
    const current = cameraOf(room.localParticipant);
    if (current) {
      stoppingCamera.current = true;
      try {
        // LiveKit сам гасит камеру при снятии; место освобождает LocalTrackUnpublished.
        await room.localParticipant.unpublishTrack(current as LocalTrack).catch(() => {});
      } finally {
        stoppingCamera.current = false;
      }
      refresh(room);
      return;
    }
    setCameraBusy(true);
    setError(null);
    // Сначала камера: если браузер её не даст, место в комнате не занимаем.
    let track: MediaStreamTrack;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } },
      });
      track = stream.getVideoTracks()[0];
    } catch (err) {
      setError(cameraErrorText(err));
      setCameraBusy(false);
      return;
    }
    try {
      await cameraRequest(true);
      await waitForPermission(lk, room, "camera");
      if (roomRef.current !== room) throw new Error("left");
      const publication = await room.localParticipant.publishTrack(track, {
        source: lk.Track.Source.Camera,
        name: "camera",
        simulcast: true,
        videoEncoding: lk.VideoPresets.h720.encoding,
        videoSimulcastLayers: [lk.VideoPresets.h180, lk.VideoPresets.h360],
      });
      // Камеру выдернули — выключаем, как будто нажали кнопку.
      track.addEventListener("ended", () => {
        if (roomRef.current === room && publication.track && cameraOf(room.localParticipant) === publication.track) {
          void room.localParticipant.unpublishTrack(publication.track).then(() => refresh(room));
        }
      });
    } catch (err) {
      track.stop();
      void cameraRequest(false).catch(() => {});
      if (roomRef.current === room) setError(errorText(err, "Не удалось включить камеру. Попробуйте ещё раз."));
    }
    setCameraBusy(false);
    refresh(room);
  };

  const screenRequest = (on: boolean) => {
    const me = meRef.current;
    if (!me) return Promise.resolve();
    return http.post(`/guest/${encodeURIComponent(code)}/screen`, { ...me, on });
  };

  const startScreen = async (mode: ScreenMode, shareAudio: boolean) => {
    const room = roomRef.current;
    const lk = lkRef.current;
    if (!room || !lk || screenBusy) return;
    setScreenBusy(true);
    setError(null);
    screenMode.current = mode;
    // Сначала выбор экрана: браузер разрешает его только сразу после нажатия кнопки.
    let tracks: MediaStreamTrack[];
    try {
      tracks = (await captureScreen(shareAudio, mode)).getTracks();
    } catch (err) {
      if (roomRef.current !== room) return;
      setScreenBusy(false);
      setError(screenErrorText(err, shareAudio));
      return;
    }
    try {
      if (roomRef.current !== room) throw new Error("left");
      await screenRequest(true);
      await waitForPermission(lk, room, "screen_share");
      if (roomRef.current !== room) throw new Error("left");
      await publishScreen(lk, room, tracks, mode);
      if (shareAudio && !tracks.some((track) => track.kind === "audio")) setError(noScreenAudioText());
      void playStarSound("screenOn");
    } catch (err) {
      tracks.forEach((track) => track.stop());
      if (roomRef.current !== room) return;
      stoppingScreen.current = true;
      await unpublishScreen(room);
      stoppingScreen.current = false;
      void screenRequest(false).catch(() => {});
      setError(errorText(err, "Не удалось начать показ экрана. Попробуйте ещё раз."));
    }
    if (roomRef.current !== room) return;
    setScreenBusy(false);
    syncRef.current();
  };

  const stopScreen = async () => {
    const room = roomRef.current;
    if (!room) return;
    stoppingScreen.current = true;
    // Место освобождает LocalTrackUnpublished.
    await unpublishScreen(room);
    stoppingScreen.current = false;
    if (roomRef.current === room) syncRef.current();
  };

  const addScreenAudio = async () => {
    const room = roomRef.current;
    const lk = lkRef.current;
    if (!room || !lk || screenBusy) return;
    setScreenBusy(true);
    setError(null);
    try {
      if (!(await addAudioToScreen(lk, room, screenMode.current, () => roomRef.current === room))) setError(noScreenAudioText());
    } catch (err) {
      if (roomRef.current === room) setError(screenErrorText(err, true));
    }
    if (roomRef.current !== room) return;
    setScreenBusy(false);
    syncRef.current();
  };

  const setScreenAudio = async (on: boolean) => {
    const publication = [...(roomRef.current?.localParticipant.trackPublications.values() ?? [])]
      .find((pub) => pub.source === "screen_share_audio");
    await (on ? publication?.unmute() : publication?.mute())?.catch(() => setError("Не удалось изменить передачу звука"));
    syncRef.current();
  };

  const me = list.find((p) => p.me);
  const cameras = list.filter((p) => p.camera);
  const handOf = (p: Person) => (p.me ? handUp : hands.includes(p.id));

  const recorderName = recording?.by ? list.find((p) => p.id === recording.by)?.name ?? null : null;
  const recordingKey = recording ? `${recording.by ?? ""}:${recording.since ?? ""}` : null;
  const recordingAlert = recording && recordingKey !== recordingSeen && !recordingAlertOff(`guest:${code}`) && (
    <RecordingAlert
      who={recorderName ?? "Участник"}
      where="Запись сохранится в чате комнаты у участников Звезды."
      onClose={(dontShow) => {
        if (dontShow) turnRecordingAlertOff(`guest:${code}`);
        setRecordingSeen(recordingKey);
      }}
    />
  );

  const othersSharing = screens.filter((screen) => !screen.mine);

  const controls = <div className={s.controls}>
    {recording && <div className={s.recording} role="status">
      {recording.pausedAt ? "⏸ Запись встречи на паузе" : "● Идёт запись встречи"}{recorderName ? ` · ${recorderName}` : ""}
      {recording.since && <> · <RecordingClock since={recording.since} pausedAt={recording.pausedAt} pausedMs={recording.pausedMs} /></>}
    </div>}
    {recordingAlert}
    {needsUnlock && <button type="button" className={s.primary} onClick={() => void roomRef.current?.startAudio().then(() => setNeedsUnlock(false))}>
      🔊 Нажмите, чтобы слышать собеседников
    </button>}
    {!info?.listen_only && <button type="button" className={micOn ? s.secondary : s.danger} onClick={() => void toggleMic()}>
      {micOn ? "🎙 Выключить микрофон" : "🔇 Включить микрофон"}
    </button>}
    <button type="button" className={deafened ? s.danger : s.secondary} aria-pressed={deafened} onClick={() => void toggleDeafen()}>
      {deafened ? "🔈 Включить звук собеседников" : "🔇 Не слышать собеседников"}
    </button>
    {!info?.listen_only && <button type="button" className={s.secondary} disabled={cameraBusy} aria-pressed={!!me?.camera}
      onClick={() => void toggleCamera()}>
      {cameraBusy ? "📷 Включаем камеру…" : me?.camera ? "📷 Выключить камеру" : "📷 Включить камеру"}
    </button>}
    {canShareScreen() && <GuestScreenButton sharing={screens.some((screen) => screen.mine)} busy={screenBusy}
      full={othersSharing.length >= screenLimit("work")} others={othersSharing.map((screen) => screen.name).join(" и ")}
      onStart={(mode, shareAudio) => void startScreen(mode, shareAudio)} onStop={() => void stopScreen()} />}
    <button type="button" className={handUp ? s.handUp : s.secondary} aria-pressed={handUp} onClick={() => raiseHand(!handUp)}>
      {handUp ? "✋ Опустить руку" : "✋ Поднять руку"}
    </button>
    <button type="button" className={s.danger} onClick={() => void leave()}>Выйти из Комнаты</button>
  </div>;

  // То же — для мини-формы поверх показа на весь экран: коротко, значками; полная панель — в «Ещё».
  const micLabel = micOn ? "Выключить микрофон" : "Включить микрофон";
  const soundLabel = deafened ? "Включить звук собеседников" : "Не слышать собеседников";
  const handLabel = handUp ? "Опустить руку" : "Поднять руку";
  const miniControls = <>
    {!info?.listen_only && <button type="button" className={`${c.ctrl} ${micOn ? "" : c.ctrlOff}`} aria-label={micLabel} title={micLabel}
      onClick={() => void toggleMic()}>{micOn ? <IconStarMic /> : <IconStarMicOff />}</button>}
    <button type="button" className={`${c.ctrl} ${deafened ? c.ctrlOff : ""}`} aria-label={soundLabel} title={soundLabel}
      onClick={() => void toggleDeafen()}>{deafened ? <IconStarHeadphonesOff /> : <IconStarHeadphones />}</button>
    <button type="button" className={`${c.ctrl} ${handUp ? c.ctrlHand : ""}`} aria-pressed={handUp} aria-label={handLabel} title={handLabel}
      onClick={() => raiseHand(!handUp)}><Hand /></button>
    <button type="button" className={s.danger} aria-label="Выйти из Комнаты" title="Выйти из Комнаты" onClick={() => void leave()}>Выйти</button>
  </>;

  return (
    <div className={s.page}>
      <div className={`${s.card} ${state === "in" && screens.length ? s.cardWithScreen
        : state === "in" && cameras.length ? s.cardWithCameras : ""}`}>
        <QuazarMark className={s.logo} title="Quazar" />
        {!info && !error && <p className={s.hint}>Открываем приглашение…</p>}
        {info && (
          <>
            <div className={s.title}>{info.room_name}</div>
            <div className={s.sub}>{info.star_name} · вас пригласили как гостя</div>
          </>
        )}
        {error && <div className={s.error}>{error}</div>}

        {info && signedIn && <p className={s.hint}>Открываем в Quazar…</p>}
        {info && !signedIn && state !== "in" && state !== "left" && (
          <form className={s.form} onSubmit={(e) => void join(e)}>
            <input
              className={s.input}
              value={name}
              maxLength={40}
              autoFocus
              placeholder="Как вас представить?"
              aria-label="Ваше имя"
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit" className={s.primary} disabled={!name.trim() || state === "joining"}>
              {state === "joining" ? "Входим…" : "Войти в Комнату"}
            </button>
            <p className={s.hint}>
              {info.listen_only
                ? "В этой комнате только слушают — микрофон не понадобится."
                : "Браузер спросит доступ к микрофону. Регистрироваться не нужно."}
            </p>
            {state === "form" && (
              <p className={s.hint}>
                Есть аккаунт Quazar?{" "}
                <button type="button" className={s.linkButton} onClick={openInApp}>
                  Войдите
                </button>{" "}
                — и Комната появится в приложении под вашим именем.
              </p>
            )}
          </form>
        )}

        {state === "in" && (
          <>
            {screens.length > 0 && <section aria-label="Демонстрация экрана в комнате">
              <ScreenStages placeInside="в комнате" controls={controls} miniControls={miniControls} people={list.length}
                screens={screens.map((screen) => ({
                  userId: screen.userId, name: screen.name, isMine: screen.mine, pointersEnabled: false,
                  onStop: screen.mine ? () => void stopScreen() : undefined,
                  screen: screen.track ? { userId: screen.userId, isLocal: screen.mine, track: screen.track, hasAudio: screen.hasAudio } : null,
                  audioControls: screen.mine
                    ? <ShareScreenAudioToggle enabled={screen.audioOn} available={screen.hasAudio}
                      onChange={(on) => void setScreenAudio(on)} onAdd={() => void addScreenAudio()} />
                    : <ScreenAudioControls available={screen.hasAudio}
                    sharerId={screens.length > 1 ? screen.userId : undefined} label={screens.length > 1 ? screen.name : undefined} />,
                }))} />
            </section>}
            {cameras.length > 0 && <section className={s.cameras} aria-label="Камеры">
              {cameras.map((p) => {
                const big = bigCamera === p.id;
                return <button key={p.id} type="button"
                  className={`${s.cameraTile} ${big ? s.cameraBig : ""} ${p.speaking && p.micOn ? s.cameraSpeaking : ""}`}
                  onClick={() => setBigCamera(big ? null : p.id)}
                  aria-label={big ? "Свернуть видео" : `Развернуть видео: ${p.name}`}>
                  <PeerVideo track={p.camera!} mirror={p.me} className={s.cameraVideo} />
                  <span className={s.cameraName}>{p.name}{p.me ? " — вы" : ""}{" "}{handOf(p) && <HandMark size={18} />}</span>
                </button>;
              })}
            </section>}
            <div className={s.people} aria-label="Кто в комнате">
              {list.map((p) => (
                <div key={p.id} className={s.person}>
                  <span className={p.speaking && p.micOn ? `${s.avatar} ${s.speaking}` : s.avatar}>
                    {p.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className={s.personName}>
                    {p.name}
                    {p.me ? " — вы" : ""}
                  </span>
                  {handOf(p) && <HandMark />}
                  <span className={s.personState}>{p.micOn ? (p.speaking ? "говорит" : "") : "🔇"}</span>
                </div>
              ))}
            </div>
            {controls}
          </>
        )}

        {state === "left" && (
          <>
            <p className={s.hint}>Вы вышли из Комнаты.</p>
            <button type="button" className={s.secondary} onClick={() => setState("form")}>
              Войти снова
            </button>
          </>
        )}
      </div>
      <div ref={audioRef} hidden />
    </div>
  );
}
