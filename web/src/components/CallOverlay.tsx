import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { AlarmClock } from "lucide-react";
import Mark from "./constellation/Mark";
import { applyOutput } from "../calls/devices";
import { useVoiceLevel } from "../calls/voiceLevel";
import { useCallStore, type Reconnecting } from "../store/call";
import { useCallViewStore } from "../store/callView";
import { useDevicesStore } from "../store/devices";
import { useAuthStore } from "../store/auth";
import { useChatStore } from "../store/chat";
import { useUiStore } from "../store/ui";
import { useRemindersStore } from "../store/reminders";
import { usePhoneLayout } from "../navigation/usePhoneLayout";
import { displayName } from "../utils/profile";
import AudioDevices from "./AudioDevices";
import Dialog from "./constellation/Dialog";
import UserAvatar from "./UserAvatar";
import {
  IconChat, IconExpand, IconFlipCamera, IconMinimize, IconPhone, IconPip, IconScreenShare, IconScreenStop,
  IconStarAudioSettings, IconStarCamera, IconStarCameraOff, IconStarMic, IconStarMicOff,
} from "./icons";
import s from "./CallOverlay.module.css";
import ScreenAudioControls, { ShareScreenAudioToggle } from "./ScreenAudioControls";
import ScreenAudioPlayer from "./ScreenAudioPlayer";
import ScreenShareDialog from "./ScreenShareDialog";
import { usePresenting } from "../notifications/presenting";
import NoiseControls from "./NoiseControls";

/**
 * Личный звонок — «Двойная звезда»: собеседник и вы — две звезды на общей орбите,
 * у того, кто говорит, вспыхивает зелёная корона. Звонок можно свернуть в капсулу
 * или открыть рядом переписку с этим человеком (на компьютере).
 */

/** Окно уже, чем это, — переписку рядом со звонком не открываем (сворачиваем в капсулу). */
const CHAT_BESIDE_MIN_WIDTH = 900;
/** Сколько без движения мыши видео-звонок прячет кнопки. */
const CHROME_HIDE_MS = 3000;

export const QUICK_REPLIES: { label: string; text: string; remindMin?: number }[] = [
  { label: "Перезвоню через 10 мин", text: "Не могу говорить, перезвоню через 10 минут", remindMin: 10 },
  { label: "Не могу, напиши", text: "Не могу говорить, напиши, пожалуйста" },
  { label: "На встрече", text: "Я на встрече, перезвоню позже" },
];

/** «Переподключение… 7 с» и пояснение, чья связь пропала. */
function ReconnectNotice({ reason, deadline }: { reason: Reconnecting; deadline: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!reason) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [reason]);
  if (!reason) return null;
  const left = deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
  return (
    <div className={s.reconnect} role="status" aria-live="polite">
      <div className={s.reconnectTitle}>
        Переподключение…{left !== null ? ` ${left} с` : ""}
      </div>
      {reason === "self" && (
        <div className={s.reconnectHint}>Пропала связь с интернетом. Ждём, когда сеть вернётся</div>
      )}
      {reason === "peer" && <div className={s.reconnectHint}>У собеседника пропала связь</div>}
    </div>
  );
}

function statusLabel(
  phase: string,
  error: string | null,
  endReason: string | null,
  isVideo: boolean
) {
  if (error) return error;
  switch (phase) {
    case "outgoing":
      return isVideo ? "Видеовызов…" : "Вызов…";
    case "incoming":
      return isVideo ? "Входящий видеозвонок" : "Входящий звонок";
    case "connecting":
      return "Соединение…";
    case "active":
      return isVideo ? "Видеосвязь" : "Разговор";
    case "ended":
      if (endReason === "busy") return "Занято";
      if (endReason === "unavailable") return "Недоступен";
      if (endReason === "reject") return "Отклонён";
      if (endReason === "failed") return "Сбой соединения";
      if (endReason === "timeout") return "Нет ответа";
      return "Звонок завершён";
    default:
      return "";
  }
}

/** 12:48 или 1:02:03. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
}

/** «14 мин 20 с», «45 с», «1 ч 2 мин». */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h) return `${h} ч${m ? ` ${m} мин` : ""}`;
  if (m) return `${m} мин${sec ? ` ${sec} с` : ""}`;
  return `${sec} с`;
}

function Clock({ since, className }: { since: number; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className={className}>{formatClock(now - since)}</span>;
}

/** Ответ текстом вместо звонка; «Перезвоню через 10 мин» ещё и ставит напоминание на это сообщение. */
async function quickReply(chatId: string | null, reply: (typeof QUICK_REPLIES)[number]) {
  if (!chatId) return;
  try {
    const id = await useChatStore.getState().sendMessage(chatId, reply.text);
    if (id && reply.remindMin) {
      await useRemindersStore.getState().set({ kind: "chat", chatId, messageId: id }, new Date(Date.now() + reply.remindMin * 60_000));
    }
  } catch {
    // Не отправилось — звонок всё равно отклонён; сообщение можно написать вручную.
  }
}

/** Открыть переписку с собеседником (на телефоне — экраном чата). */
function openPeerChat(chatId: string | null, phone: boolean) {
  if (!chatId) return;
  const ui = useUiStore.getState();
  if (ui.tab !== "chats") ui.setTab("chats");
  void useChatStore.getState().selectChat(chatId);
  if (phone) ui.setMobileChatOpen(true);
}

interface StarProps {
  name: string;
  /** Подпись под звездой, если не имя («Вы»). */
  label?: string;
  avatarUrl: string | null;
  role: "peer" | "me";
  speaking: boolean;
  dim?: boolean;
  muted?: boolean;
  caption?: ReactNode;
  levelRef: React.RefObject<HTMLDivElement>;
}

function Star({ name, label, avatarUrl, role, speaking, dim, muted, caption, levelRef }: StarProps) {
  const cls = [s.star, role === "peer" ? s.starPeer : s.starMe, speaking ? s.speaking : "", dim ? s.dim : ""].join(" ");
  return (
    <div className={cls}>
      <div className={s.starBody} ref={levelRef}>
        <span className={s.corona} aria-hidden />
        <UserAvatar username={name} avatarUrl={avatarUrl} className={s.starAvatar} />
        {muted && (
          <span className={s.muteBadge} title="Микрофон выключен" role="img" aria-label="Микрофон выключен">
            <IconStarMicOff size={14} />
          </span>
        )}
      </div>
      <div className={s.starName}>
        {label ?? name}
        {caption && <small>{caption}</small>}
      </div>
    </div>
  );
}

type Corner = "tl" | "tr" | "bl" | "br";

/** Своё видео — круглая «луна»: тянется мышью или пальцем и прилипает к ближайшему углу. */
function Moon({ children, screen, corner, onCorner }: {
  children: ReactNode; screen: boolean; corner: Corner; onCorner: (c: Corner) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null);

  const down = (e: ReactPointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    setOffset({ x: dx, y: dy });
  };
  const up = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setOffset(null);
    if (!d?.moved) return;
    const parent = ref.current?.parentElement?.getBoundingClientRect();
    if (!parent) return;
    const left = e.clientX - parent.left < parent.width / 2;
    const top = e.clientY - parent.top < parent.height / 2;
    onCorner(`${top ? "t" : "b"}${left ? "l" : "r"}` as Corner);
  };

  const style: CSSProperties | undefined = offset ? { translate: `${offset.x}px ${offset.y}px`, transition: "none" } : undefined;
  return (
    <div
      ref={ref}
      className={`${s.moon} ${s[`moon_${corner}`]} ${screen ? s.moonScreen : ""}`}
      style={style}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      title="Перетащите в любой угол"
    >
      {children}
    </div>
  );
}

/** Входящий: принять — свайп вправо, отклонить — влево (или просто нажать на кнопку). */
function SwipeAnswer({ onAccept, onReject }: { onAccept: () => void; onReject: () => void }) {
  const track = useRef<HTMLDivElement>(null);
  const start = useRef<number | null>(null);
  const [dx, setDx] = useState(0);
  const down = (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    start.current = e.clientX;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const move = (e: ReactPointerEvent) => {
    if (start.current === null) return;
    setDx(e.clientX - start.current);
  };
  const up = () => {
    if (start.current === null) return;
    start.current = null;
    const width = track.current?.getBoundingClientRect().width ?? 300;
    if (dx > width * 0.3) onAccept();
    else if (dx < -width * 0.3) onReject();
    setDx(0);
  };
  const lean = Math.max(-1, Math.min(1, dx / 120));
  return (
    <div
      ref={track}
      className={s.swipe}
      style={{ "--qz-lean": lean } as CSSProperties}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <button type="button" className={s.reject} onClick={onReject} aria-label="Отклонить">
        <IconPhone size={24} />
      </button>
      <span className={s.swipeHint} aria-hidden>‹ отклонить · принять ›</span>
      <button type="button" className={s.accept} onClick={onAccept} aria-label="Принять">
        <IconPhone size={24} />
      </button>
    </div>
  );
}

export default function CallOverlay() {
  const phase = useCallStore((st) => st.phase);
  // Входящий звонок во время демонстрации экрана не показываем; идёт ещё, когда показ кончился, — появится.
  const presenting = usePresenting();
  const chatId = useCallStore((st) => st.chatId);
  const peerUserId = useCallStore((st) => st.peerUserId);
  const peerUsername = useCallStore((st) => st.peerUsername);
  const peerAvatarUrl = useCallStore((st) => st.peerAvatarUrl);
  const media = useCallStore((st) => st.media);
  const muted = useCallStore((st) => st.muted);
  const remoteStream = useCallStore((st) => st.remoteStream);
  const remoteScreenStream = useCallStore((st) => st.remoteScreenStream);
  const remoteScreenAudio = useCallStore((st) => st.remoteScreenAudio);
  const screenAudioAvailable = useCallStore((st) => st.screenAudioAvailable);
  const sharingScreenAudio = useCallStore((st) => st.sharingScreenAudio);
  const screenAudioNotice = useCallStore((st) => st.screenAudioNotice);
  const setScreenAudioSharing = useCallStore((st) => st.setScreenAudioSharing);
  const addScreenAudio = useCallStore((st) => st.addScreenAudio);
  const canSendScreenAudio = useCallStore((st) => st.canSendScreenAudio);
  const localStream = useCallStore((st) => st.localStream);
  const error = useCallStore((st) => st.error);
  const endReason = useCallStore((st) => st.endReason);
  const reconnecting = useCallStore((st) => st.reconnecting);
  const reconnectDeadline = useCallStore((st) => st.reconnectDeadline);
  const accept = useCallStore((st) => st.accept);
  const reject = useCallStore((st) => st.reject);
  const hangup = useCallStore((st) => st.hangup);
  const toggleMute = useCallStore((st) => st.toggleMute);
  const toggleCamera = useCallStore((st) => st.toggleCamera);
  const flipCamera = useCallStore((st) => st.flipCamera);
  const toggleScreenShare = useCallStore((st) => st.toggleScreenShare);
  const canSendVideo = useCallStore((st) => st.canSendVideo);
  const localVideo = useCallStore((st) => st.localVideo);
  const remoteVideo = useCallStore((st) => st.remoteVideo);
  const noiseSuppression = useCallStore((st) => st.noiseSuppression);
  const toggleNoiseSuppression = useCallStore((st) => st.toggleNoiseSuppression);
  const me = useAuthStore((st) => st.user);

  const view = useCallViewStore((st) => st.view);
  const setView = useCallViewStore((st) => st.setView);
  const capsulePos = useCallViewStore((st) => st.capsule);
  const phone = usePhoneLayout();

  const audioRef = useRef<HTMLAudioElement>(null);
  const output = useDevicesStore((st) => st.output);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [screenDialogOpen, setScreenDialogOpen] = useState(false);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  // «На весь экран»: разворачиваем всё окно звонка — кнопки и окна настроек остаются видны.
  // nativeFull — полноэкранный режим браузера; expanded — запасной (iPhone): на всю страницу.
  const rootRef = useRef<HTMLDivElement>(null);
  const [nativeFull, setNativeFull] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const stageFull = nativeFull || expanded;
  const [moonCorner, setMoonCorner] = useState<Corner>("br");
  const [chromeHidden, setChromeHidden] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Время разговора: с первого «соединились» до конца; в итоге — сколько говорили.
  const [since, setSince] = useState<number | null>(null);
  const [talked, setTalked] = useState<number | null>(null);
  useEffect(() => {
    if (phase === "active") setSince((v) => v ?? Date.now());
    else if (phase === "ended") setTalked((v) => (since ? Date.now() - since : v));
    else if (phase === "idle" || phase === "incoming" || phase === "outgoing") {
      setSince(null);
      setTalked(null);
    }
    // since читаем на момент смены фазы.
  }, [phase]);

  // Новый звонок всегда начинается на весь экран; входящий — тоже (его нельзя пропустить).
  useEffect(() => {
    if (phase === "idle" || phase === "incoming") setView("full");
  }, [phase, setView]);
  // Окно сузили — переписка рядом не помещается: звонок сворачивается в капсулу.
  useEffect(() => {
    if (view !== "chat") return;
    const check = () => {
      if (phone || window.innerWidth < CHAT_BESIDE_MIN_WIDTH) setView("mini");
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [view, phone, setView]);

  const isVideo = media.video === true;
  const remoteShows = remoteVideo.video || remoteVideo.screen;
  const talking = phase === "outgoing" || phase === "connecting" || phase === "active";
  // Видео появилось хотя бы с одной стороны — даже в аудиозвонке переходим на экран с видео.
  const showVideoStage = (isVideo || !!localVideo || remoteShows) && talking;
  const showRemoteVideo = !!remoteStream && remoteShows;
  const mini = view === "mini" && talking;
  const beside = view === "chat" && talking;

  // Корона: громкость собеседника и своя (дуга на кнопке микрофона).
  const peerStarRef = useRef<HTMLDivElement>(null);
  const meStarRef = useRef<HTMLDivElement>(null);
  const micRef = useRef<HTMLButtonElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const peerSpeaking = useVoiceLevel(remoteStream, [peerStarRef, stageRef, capsuleRef], phase === "active");
  const meSpeaking = useVoiceLevel(localStream, [meStarRef, micRef], phase === "active" && !muted);

  // Звук собеседника всегда идёт через <audio>, видео — без звука: при переключениях
  // камеры и экрана звук не прерывается и не двоится.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (remoteStream) {
      el.srcObject = remoteStream;
      void el.play().catch(() => undefined);
    } else {
      el.srcObject = null;
    }
  }, [remoteStream]);

  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el) return;
    if (remoteStream && showRemoteVideo) {
      el.srcObject = remoteStream;
      void el.play().catch(() => undefined);
    } else {
      el.srcObject = null;
    }
  }, [remoteStream, showRemoteVideo, showVideoStage, mini]);

  // Звук собеседника — в выбранный динамик (где браузер это умеет).
  useEffect(() => {
    void applyOutput(audioRef.current, output);
  }, [output, remoteStream]);

  useEffect(() => {
    const el = localVideoRef.current;
    if (!el) return;
    if (localStream && localVideo) {
      el.srcObject = localStream;
      void el.play().catch(() => undefined);
    } else {
      el.srcObject = null;
    }
  }, [localStream, localVideo, showVideoStage, mini]);

  useEffect(() => {
    const onChange = () => setNativeFull(!!rootRef.current && document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Видео пропало (звонок закончился, собеседник выключил показ) или звонок свернули — выходим из полноэкранного режима.
  useEffect(() => {
    if (showVideoStage && view === "full") return;
    setExpanded(false);
    if (rootRef.current && document.fullscreenElement === rootRef.current) void document.exitFullscreen().catch(() => {});
  }, [showVideoStage, view]);

  // Esc: сперва выход из «на всю страницу», потом — свернуть звонок в капсулу.
  useEffect(() => {
    if (!talking) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (expanded) setExpanded(false);
      else if (!nativeFull && !devicesOpen && !screenDialogOpen && view !== "mini") setView("mini");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, nativeFull, talking, devicesOpen, screenDialogOpen, view, setView]);

  // Видео: кнопки и шапка прячутся, пока мышь не двигается; на сенсоре — по касанию.
  const videoChromeAuto = showVideoStage && showRemoteVideo && !reconnecting && !devicesOpen && !screenDialogOpen && !mini;
  const wake = () => {
    setChromeHidden(false);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (videoChromeAuto) hideTimer.current = setTimeout(() => setChromeHidden(true), CHROME_HIDE_MS);
  };
  useEffect(() => {
    wake();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [videoChromeAuto]);

  const toggleStageFull = () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    const root = rootRef.current;
    if (root && document.fullscreenElement === root) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    if (root?.requestFullscreen) void root.requestFullscreen().catch(() => setExpanded(true));
    else setExpanded(true);
  };

  if (phase === "idle" || (phase === "incoming" && presenting)) return null;

  const name = peerUsername || "Собеседник";
  const status = statusLabel(phase, error, endReason, isVideo);
  const videoReady = phase === "active" && canSendVideo();
  const videoHint = phase !== "active" ? "Станет доступно, когда соединение установится" : "Собеседник не поддерживает видео в этом звонке";
  const canShareScreen = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;
  const canPip = typeof document !== "undefined" && document.pictureInPictureEnabled && showRemoteVideo;
  const peerLost = reconnecting === "peer" || reconnecting === "media";

  const rejectIncoming = () => {
    reject();
    useCallStore.getState().clearEnded();
  };
  const answerWithText = (reply: (typeof QUICK_REPLIES)[number]) => {
    const target = chatId;
    rejectIncoming();
    void quickReply(target, reply);
  };
  const showChat = () => {
    if (!phone && window.innerWidth >= CHAT_BESIDE_MIN_WIDTH) {
      if (view === "chat") {
        setView("full");
        return;
      }
      openPeerChat(chatId, false);
      setView("chat");
    } else {
      openPeerChat(chatId, true);
      setView("mini");
    }
  };

  const micButton = (
    <button
      ref={micRef}
      type="button"
      className={`${s.btn} ${s.micBtn} ${muted ? s.btnOff : ""}`}
      onClick={toggleMute}
      aria-label={muted ? "Включить микрофон" : "Выключить микрофон"}
      title={muted ? "Включить микрофон" : "Выключить микрофон"}
    >
      {muted ? <IconStarMicOff size={22} /> : <IconStarMic size={22} />}
      <span className={s.lbl}>Микрофон</span>
    </button>
  );

  const cameraButton = (
    <button
      type="button"
      className={`${s.btn} ${s.lift1} ${localVideo === "camera" ? s.btnOn : ""}`}
      onClick={() => void toggleCamera()}
      disabled={!videoReady}
      aria-label={localVideo === "camera" ? "Выключить камеру" : "Включить камеру"}
      title={videoReady ? (localVideo === "camera" ? "Выключить камеру" : "Включить камеру") : videoHint}
    >
      {localVideo === "camera" ? <IconStarCamera size={22} /> : <IconStarCameraOff size={22} />}
      <span className={s.lbl}>Камера</span>
    </button>
  );

  const screenButton = canShareScreen ? (
    <button
      type="button"
      className={`${s.btn} ${s.lift2} ${localVideo === "screen" ? s.btnLive : ""}`}
      onClick={() => (localVideo === "screen" ? void toggleScreenShare() : setScreenDialogOpen(true))}
      disabled={!videoReady}
      aria-label={localVideo === "screen" ? "Остановить показ экрана" : "Показать экран"}
      title={videoReady ? (localVideo === "screen" ? "Остановить показ экрана" : "Показать экран") : videoHint}
    >
      {localVideo === "screen" ? <IconScreenStop size={22} /> : <IconScreenShare size={22} />}
      <span className={s.lbl}>Экран</span>
    </button>
  ) : null;

  const soundButton = (
    <button
      type="button"
      className={`${s.btn} ${s.lift1}`}
      onClick={() => setDevicesOpen(true)}
      aria-label="Микрофон и динамик"
      title="Микрофон, динамик и шумоподавление"
    >
      <IconStarAudioSettings size={22} />
      <span className={s.lbl}>Звук</span>
    </button>
  );

  const flipButton = localVideo === "camera" && phone ? (
    <button type="button" className={s.btn} onClick={() => void flipCamera()} aria-label="Переключить камеру" title="Переключить камеру">
      <IconFlipCamera size={22} />
      <span className={s.lbl}>Другая</span>
    </button>
  ) : null;

  const chatButton = (
    <button
      type="button"
      className={`${s.btn} ${beside ? s.btnOn : ""}`}
      onClick={showChat}
      aria-pressed={beside}
      aria-label={beside ? "Скрыть переписку" : "Переписка"}
      title={beside ? "Скрыть переписку" : "Переписка с собеседником, не кладя трубку"}
    >
      <IconChat size={22} />
      <span className={s.lbl}>Чат</span>
    </button>
  );

  const endButton = (
    <button type="button" className={s.end} onClick={hangup} aria-label="Завершить" title="Завершить звонок">
      <IconPhone size={26} />
    </button>
  );

  const dock = (
    <div className={s.dock}>
      {micButton}
      {cameraButton}
      {screenButton}
      {flipButton}
      {soundButton}
      {chatButton}
      <span className={s.sep} aria-hidden />
      {endButton}
    </div>
  );

  const fullButton = showRemoteVideo && !beside ? (
    <button
      type="button"
      className={s.chip}
      onClick={toggleStageFull}
      aria-label={stageFull ? "Выйти из полноэкранного режима" : "На весь экран"}
      title={stageFull ? "Выйти из полноэкранного режима (Esc)" : "На весь экран (двойной клик по видео)"}
    >
      <IconExpand size={14} /> <span className={s.chipText}>{stageFull ? "Обычный размер" : "На весь экран"}</span>
    </button>
  ) : null;

  const pipButton = canPip ? (
    <button
      type="button"
      className={s.chip}
      onClick={() => void remoteVideoRef.current?.requestPictureInPicture().catch(() => {})}
      aria-label="Картинка в картинке"
      title="Картинка в картинке: видео собеседника поверх других окон"
    >
      <IconPip size={14} /> <span className={s.chipText}>Поверх окон</span>
    </button>
  ) : null;

  const minimizeButton = (
    <button type="button" className={s.chip} onClick={() => setView("mini")} aria-label="Свернуть звонок" title="Свернуть звонок (Esc)">
      <IconMinimize size={14} /> <span className={s.chipText}>Свернуть</span>
    </button>
  );

  const statusChip = (
    <span className={s.chip} role="status">
      <span className={phase === "active" && !reconnecting ? s.liveDot : s.waitDot} aria-hidden />
      {since && phase === "active" ? <Clock since={since} className={s.clock} /> : status}
    </span>
  );

  const binary = (
    <div className={`${s.binary} ${reconnecting ? s.binaryLost : ""} ${phase !== "active" ? s.binaryWaiting : ""}`}>
      <span className={s.orbit} aria-hidden />
      <Star
        role="peer"
        name={name}
        avatarUrl={peerAvatarUrl}
        speaking={peerSpeaking && !peerLost}
        dim={peerLost}
        levelRef={peerStarRef}
        caption={peerLost ? "нет связи" : phase === "active" ? (peerSpeaking ? "говорит" : "\u00a0") : status}
      />
      <Star
        role="me"
        name={displayName(me) ?? "Вы"}
        label="Вы"
        avatarUrl={me?.avatar_url ?? null}
        speaking={meSpeaking}
        dim={reconnecting === "self"}
        muted={muted}
        levelRef={meStarRef}
        caption={muted ? "микрофон выкл." : undefined}
      />
    </div>
  );

  const screenAudio = (remoteVideo.screen || localVideo === "screen") && (
    <div className={s.screenAudioControls}>
      {remoteVideo.screen && (
        <>
          <ScreenAudioControls available={remoteScreenAudio && !!remoteScreenStream?.getAudioTracks().length} />
          {remoteScreenAudio && remoteScreenStream && <ScreenAudioPlayer stream={remoteScreenStream} />}
        </>
      )}
      {localVideo === "screen" && (
        <ShareScreenAudioToggle enabled={sharingScreenAudio} available={screenAudioAvailable} onChange={setScreenAudioSharing}
          onAdd={() => void addScreenAudio()} />
      )}
      {screenAudioNotice && <p className={s.hint} role="status">{screenAudioNotice}</p>}
    </div>
  );

  let body: ReactNode;
  if (phase === "incoming") {
    body = (
      <div className={s.incoming}>
        <div className={s.comet}>
          <span className={s.tail} aria-hidden />
          <span className={s.rings} aria-hidden><i /><i /><i /></span>
          <UserAvatar username={name} avatarUrl={peerAvatarUrl} className={s.cometAvatar} />
        </div>
        <div className={s.incomingName}>{name}</div>
        <div className={s.status}>{status}</div>
        <SwipeAnswer onAccept={() => void accept()} onReject={rejectIncoming} />
        {chatId && (
          <div className={s.quick}>
            {QUICK_REPLIES.map((reply) => (
              <button key={reply.label} type="button" className={s.quickBtn} onClick={() => answerWithText(reply)}
                title={reply.remindMin ? `Отклонить, написать «${reply.text}» и напомнить через ${reply.remindMin} мин` : `Отклонить и написать «${reply.text}»`}>
                {!!reply.remindMin && <><Mark icon={AlarmClock} /> </>}{reply.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  } else if (phase === "ended") {
    const redial = () => {
      const { chatId: cid, peerUserId: uid } = useCallStore.getState();
      useCallStore.getState().clearEnded();
      if (!cid || !uid) return;
      void (isVideo ? useCallStore.getState().startVideoCall(cid, uid) : useCallStore.getState().startAudioCall(cid, uid));
    };
    const write = () => {
      const cid = useCallStore.getState().chatId;
      useCallStore.getState().clearEnded();
      openPeerChat(cid, phone);
    };
    body = (
      <div className={`${s.summary} ${view !== "full" ? s.summaryFloating : ""}`} role="status">
        <button type="button" className={s.summaryClose} onClick={() => useCallStore.getState().clearEnded()} aria-label="Закрыть" title="Закрыть">×</button>
        <UserAvatar username={name} avatarUrl={peerAvatarUrl} className={s.summaryAvatar} />
        <div className={s.name}>{name}</div>
        <div className={s.status}>
          {status}
          {talked && !error && endReason !== "busy" ? ` · ${formatDuration(talked)}` : ""}
        </div>
        <div className={s.summaryActions}>
          {peerUserId && chatId && (
            <button type="button" className={s.pillAccent} onClick={redial}>Перезвонить</button>
          )}
          {chatId && <button type="button" className={s.pill} onClick={write}>Написать</button>}
        </div>
      </div>
    );
  } else if (mini) {
    body = (
      <Capsule
        refEl={capsuleRef}
        pos={capsulePos}
        name={name}
        avatarUrl={peerAvatarUrl}
        speaking={peerSpeaking}
        since={phase === "active" ? since : null}
        status={reconnecting ? "Переподключение…" : status}
        onOpen={() => setView("full")}
      >
        {micButton}
        {endButton}
      </Capsule>
    );
  } else if (showVideoStage) {
    body = (
      <div
        ref={stageRef}
        className={`${s.videoStage} ${peerSpeaking ? s.stageSpeaking : ""} ${chromeHidden ? s.chromeHidden : ""}`}
        onPointerMove={wake}
        onPointerDown={wake}
      >
        {showRemoteVideo ? (
          <video
            ref={remoteVideoRef}
            className={remoteVideo.screen ? `${s.remoteVideo} ${s.remoteScreen}` : s.remoteVideo}
            autoPlay
            playsInline
            muted
            onDoubleClick={toggleStageFull}
          />
        ) : (
          <div className={s.videoPlaceholder}>{binary}</div>
        )}
        <div className={s.topBar}>
          <div className={s.who}>
            <UserAvatar username={name} avatarUrl={peerAvatarUrl} className={s.whoAvatar} />
            <div>
              <div className={s.whoName}>{name}</div>
              <div className={s.whoStatus}>
                {since && phase === "active" ? <Clock since={since} /> : status}
              </div>
            </div>
          </div>
          <div className={s.topActions}>
            {pipButton}
            {fullButton}
            {!stageFull && minimizeButton}
          </div>
        </div>
        {reconnecting && showRemoteVideo && (
          <div className={s.videoReconnect}><ReconnectNotice reason={reconnecting} deadline={reconnectDeadline} /></div>
        )}
        {localStream && localVideo && (
          <Moon screen={localVideo === "screen"} corner={moonCorner} onCorner={setMoonCorner}>
            <video
              ref={localVideoRef}
              className={localVideo === "screen" ? `${s.localVideo} ${s.localScreen}` : s.localVideo}
              autoPlay
              playsInline
              muted
            />
          </Moon>
        )}
        <div className={s.bottomBar}>
          {screenAudio}
          {dock}
        </div>
      </div>
    );
  } else {
    body = (
      <div className={s.stage}>
        <div className={s.topBar}>
          {statusChip}
          {minimizeButton}
        </div>
        {binary}
        {reconnecting && <ReconnectNotice reason={reconnecting} deadline={reconnectDeadline} />}
        <div className={s.bottomBar}>{dock}</div>
      </div>
    );
  }

  const rootClass = [
    s.root,
    stageFull && showVideoStage ? s.rootFull : "",
    mini || (phase === "ended" && view !== "full") ? s.rootMini : "",
    beside ? s.rootBeside : "",
    phase === "incoming" ? s.rootIncoming : "",
  ].filter(Boolean).join(" ");

  return (
    <div
      ref={rootRef}
      data-qz-dark=""
      className={rootClass}
      role={mini ? "region" : "dialog"}
      aria-label={isVideo ? "Видеозвонок" : "Звонок"}
    >
      <audio ref={audioRef} autoPlay playsInline />
      {body}
      {devicesOpen && (
        <Dialog title="Микрофон и динамик" onClose={() => setDevicesOpen(false)}>
          <AudioDevices />
          <NoiseControls enabled={noiseSuppression} toggle={toggleNoiseSuppression} live collapsible />
        </Dialog>
      )}
      {screenDialogOpen && <ScreenShareDialog quality={false} audioSupported={canSendScreenAudio()}
        onStart={(_mode, shareAudio) => void toggleScreenShare(shareAudio)} onClose={() => setScreenDialogOpen(false)} />}
    </div>
  );
}

/** Свёрнутый звонок: имя, время, микрофон, «Завершить». Клик по капсуле — развернуть; на компьютере её можно таскать. */
function Capsule({ refEl, pos, name, avatarUrl, speaking, since, status, onOpen, children }: {
  refEl: React.RefObject<HTMLDivElement>;
  pos: { x: number; y: number } | null;
  name: string;
  avatarUrl: string | null;
  speaking: boolean;
  since: number | null;
  status: string;
  onOpen: () => void;
  children: ReactNode;
}) {
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const setCapsule = useCallViewStore((st) => st.setCapsule);
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    const button = (e.target as HTMLElement).closest("button");
    if ((button && !button.dataset.capsuleOpen) || e.pointerType === "touch") return;
    const rect = e.currentTarget.getBoundingClientRect();
    drag.current = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    const rect = e.currentTarget.getBoundingClientRect();
    setCapsule({
      x: Math.max(4, Math.min(window.innerWidth - rect.width - 4, d.left + dx)),
      y: Math.max(4, Math.min(window.innerHeight - rect.height - 4, d.top + dy)),
    });
  };
  const up = () => {
    dragged.current = !!drag.current?.moved;
    drag.current = null;
  };
  const style: CSSProperties | undefined = pos ? { left: pos.x, top: pos.y, transform: "none" } : undefined;
  return (
    <div
      ref={refEl}
      className={`${s.capsule} ${speaking ? s.capsuleSpeaking : ""}`}
      style={style}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <button type="button" className={s.capsuleOpen} data-capsule-open="1"
        onClick={() => { if (!dragged.current) onOpen(); dragged.current = false; }} aria-label="Развернуть звонок" title="Развернуть звонок">
        <UserAvatar username={name} avatarUrl={avatarUrl} className={s.capsuleAvatar} />
        <span className={s.capsuleText}>
          <span className={s.capsuleName}>{name}</span>
          <span className={s.capsuleTime}>{since ? <Clock since={since} /> : status}</span>
        </span>
        <span className={s.wave} aria-hidden><i /><i /><i /><i /><i /></span>
      </button>
      {children}
    </div>
  );
}
