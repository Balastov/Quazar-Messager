// Показ экрана и право на него в комнате LiveKit: одно и то же у участников (store/voice) и у гостя по ссылке (GuestPage).
import type { LocalTrack, Participant, Room } from "livekit-client";
import { captureScreen, SCREEN_AUDIO_BITRATE, screenQuality, type ScreenMode } from "../calls/screenCapture";

type LiveKit = typeof import("livekit-client");

/** enum TrackSource протокола LiveKit — в permissions.canPublishSources приходят числа. */
const PROTO_SOURCE = { camera: 1, microphone: 2, screen_share: 3 } as const;
const SCREEN_AUDIO_PUBLISH = { dtx: false, audioPreset: { maxBitrate: SCREEN_AUDIO_BITRATE }, forceStereo: true };

/** Та же проверка, что делает LiveKit перед публикацией (hasPermissionsToPublish). */
export function canPublishSource(p: Participant, source: keyof typeof PROTO_SOURCE): boolean {
  const perms = p.permissions;
  if (!perms) return source === "microphone";
  const sources = (perms.canPublishSources ?? []) as unknown as number[];
  return perms.canPublish && (sources.length === 0 || sources.includes(PROTO_SOURCE[source]));
}

/** Право на экран или камеру приходит от LiveKit чуть позже ответа бэкенда — ждём его. */
export function waitForPermission(lk: LiveKit, r: Room, source: "screen_share" | "camera"): Promise<void> {
  if (canPublishSource(r.localParticipant, source)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      r.off(lk.RoomEvent.ParticipantPermissionsChanged, onChange);
      reject(new Error(`${source} permission timeout`));
    }, 5000);
    function onChange() {
      if (!canPublishSource(r.localParticipant, source)) return;
      clearTimeout(timer);
      r.off(lk.RoomEvent.ParticipantPermissionsChanged, onChange);
      resolve();
    }
    r.on(lk.RoomEvent.ParticipantPermissionsChanged, onChange);
  });
}

/** Захваченные треки экрана, которые мы публикуем (видео и, если дали, звук). */
export function localScreenTracks(r: Room): LocalTrack[] {
  const out: LocalTrack[] = [];
  for (const pub of r.localParticipant.trackPublications.values()) {
    if (pub.track && (pub.source === "screen_share" || pub.source === "screen_share_audio")) {
      out.push(pub.track);
    }
  }
  return out;
}

/** Снять свой показ с публикации — картинку и звук. */
export async function unpublishScreen(r: Room): Promise<void> {
  for (const track of localScreenTracks(r)) await r.localParticipant.unpublishTrack(track).catch(() => {});
}

/** Отдать захваченный экран в комнату; право на показ уже есть. */
export async function publishScreen(lk: LiveKit, r: Room, tracks: MediaStreamTrack[], mode: ScreenMode): Promise<void> {
  for (const track of tracks) {
    await r.localParticipant.publishTrack(track, {
      source: track.kind === "audio" ? lk.Track.Source.ScreenShareAudio : lk.Track.Source.ScreenShare,
      ...(track.kind === "audio" ? SCREEN_AUDIO_PUBLISH : { dtx: true }),
      screenShareEncoding:
        mode === "ultra"
          ? { maxBitrate: screenQuality("ultra").maxBitrate, maxFramerate: screenQuality("ultra").fps }
          : (mode === "motion" ? lk.ScreenSharePresets.h1080fps30 : lk.ScreenSharePresets.h1080fps15).encoding,
      // Текст — держим чёткость; игры — держим плавность.
      degradationPreference: mode === "detail" ? "maintain-resolution" : "maintain-framerate",
    });
  }
}

/**
 * Добавить звук к идущему показу. Источник выбирают заново: отдельно от картинки звук экрана не дают.
 * Прежний показ идёт до самой замены. false — выбранный источник звука не отдал.
 */
export async function addAudioToScreen(lk: LiveKit, r: Room, mode: ScreenMode, stillHere: () => boolean): Promise<boolean> {
  const stream = await captureScreen(true, mode);
  try {
    const audio = stream.getAudioTracks()[0];
    const picture = localScreenTracks(r).find((track) => track.kind === "video");
    if (!stillHere() || !picture) {
      stream.getTracks().forEach((track) => track.stop());
      return true;
    }
    if (!audio) {
      stream.getTracks().forEach((track) => track.stop());
      return false;
    }
    await r.localParticipant.publishTrack(audio, { source: lk.Track.Source.ScreenShareAudio, ...SCREEN_AUDIO_PUBLISH });
    const old = picture.mediaStreamTrack;
    await picture.replaceTrack(stream.getVideoTracks()[0], true);
    old.stop();
    return true;
  } catch (err) {
    stream.getTracks().forEach((track) => track.stop());
    throw err;
  }
}
