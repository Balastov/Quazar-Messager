/**
 * Микрофон гостя по ссылке: выбранное устройство и шумоподавление — как у участников (store/voice),
 * но без стора Планет, которого у гостя нет.
 */
import type { LocalTrackPublication, Room } from "livekit-client";
import { getMicrophone } from "../calls/devices";
import { micNeedsSwitch } from "../calls/micWatch";
import {
  NoiseSuppressedMic,
  getNoiseSuppressionPref,
  isNoiseSuppressionSupported,
  setBrowserNoiseSuppression,
} from "../calls/noiseSuppression";
import { canPublishSource } from "./roomScreen";

interface Source {
  raw: MediaStreamTrack;
  denoiser: NoiseSuppressedMic | null;
}

export class GuestMic {
  private source: Source | null = null;
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly room: Room, private readonly onChange: () => void = () => {}) {}

  /** Включить (первый раз — взять устройство и опубликовать) или выключить. */
  setEnabled(on: boolean): Promise<void> {
    return this.serial(async () => {
      const pub = this.publication();
      if (!on) {
        await pub?.mute();
        return;
      }
      if (this.source && pub) {
        await pub.unmute();
        return;
      }
      if (!this.source) {
        const opened = await this.open();
        if (this.closed) {
          this.stop(opened);
          return;
        }
        this.source = opened;
      }
      await this.room.localParticipant.publishTrack(this.source.denoiser?.track ?? this.source.raw, {
        source: "microphone" as LocalTrackPublication["source"],
        name: "microphone",
        dtx: true,
      });
    });
  }

  /** Выбрали другой микрофон или прежний пропал: подменяем дорожку, не выходя из разговора. */
  replace(): Promise<void> {
    return this.serial(async () => {
      const old = this.source;
      if (!old) return;
      const next = await this.open();
      if (this.closed || this.source !== old) {
        this.stop(next);
        return;
      }
      await this.publication()?.audioTrack?.replaceTrack(next.denoiser?.track ?? next.raw, true);
      this.source = next;
      this.stop(old);
    });
  }

  /** Подключили или вынули гарнитуру. */
  async devicesChanged(): Promise<void> {
    if (this.source && (await micNeedsSwitch(this.source.raw))) await this.replace();
  }

  /** Шумоподавление переключили в настройках (сама настройка уже сохранена). */
  setNoise(on: boolean): Promise<void> {
    return this.serial(async () => {
      const mic = this.source;
      if (!mic) return;
      if (mic.denoiser) {
        mic.denoiser.setEnabled(on);
        await setBrowserNoiseSuppression(mic.raw, !on);
        return;
      }
      if (!on) return;
      const denoiser = await NoiseSuppressedMic.create(mic.raw);
      if (!denoiser) return;
      if (this.closed || this.source !== mic) {
        denoiser.close();
        return;
      }
      await setBrowserNoiseSuppression(mic.raw, false);
      this.watchDenoiser(mic, denoiser);
      await this.publication()?.audioTrack?.replaceTrack(denoiser.track, true);
    });
  }

  /** Дорожку сняли. Говорить больше нельзя («Только слушать») — отпускаем устройство, гаснет индикатор. */
  unpublished(): void {
    if (this.source && !canPublishSource(this.room.localParticipant, "microphone")) this.release();
  }

  close(): void {
    this.closed = true;
    this.release();
  }

  private release(): void {
    if (this.source) this.stop(this.source);
    this.source = null;
  }

  private stop(source: Source): void {
    source.denoiser?.close();
    source.raw.stop();
  }

  private publication(): LocalTrackPublication | undefined {
    return this.room.localParticipant.getTrackPublication("microphone" as LocalTrackPublication["source"]);
  }

  private async open(): Promise<Source> {
    const wanted = getNoiseSuppressionPref() && isNoiseSuppressionSupported();
    const stream = await getMicrophone({ echoCancellation: true, autoGainControl: true, noiseSuppression: !wanted });
    const raw = stream.getAudioTracks()[0];
    if (!raw) throw new DOMException("no audio track", "NotFoundError");
    const denoiser = wanted ? await NoiseSuppressedMic.create(raw) : null;
    if (wanted && !denoiser) await setBrowserNoiseSuppression(raw, true);
    const source: Source = { raw, denoiser: null };
    if (denoiser) this.watchDenoiser(source, denoiser);
    raw.addEventListener("ended", () => {
      if (this.source?.raw === raw) void this.replace().catch(() => {}).then(this.onChange);
    }, { once: true });
    return source;
  }

  /** Шумоподавление не заработало на этом устройстве — отправляем обычный микрофон, а не тишину. */
  private watchDenoiser(source: Source, denoiser: NoiseSuppressedMic): void {
    source.denoiser = denoiser;
    denoiser.onFailed = () => {
      if (source.denoiser !== denoiser || source.raw.readyState === "ended") return;
      source.denoiser = null;
      if (this.source === source) void this.publication()?.audioTrack?.replaceTrack(source.raw, true);
      void setBrowserNoiseSuppression(source.raw, true);
      denoiser.close();
    };
  }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job);
    this.queue = next.catch(() => {});
    return next;
  }
}
