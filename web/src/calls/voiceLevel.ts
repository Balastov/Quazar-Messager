import { useEffect, useState, type RefObject } from "react";
import { rms, SpeakingGate } from "../voice/speaking";

/**
 * Громкость голоса в личном звонке — для «короны» вокруг звезды говорящего и дуги на
 * кнопке микрофона. Уровень 0…1 пишется прямо в CSS-переменную --qz-level у элементов
 * (без перерисовки React 20 раз в секунду); наружу отдаётся только «говорит / молчит».
 */
const TICK_MS = 50;

let shared: AudioContext | null = null;
function audioContext(): AudioContext | null {
  const Ctx = typeof window !== "undefined"
    ? window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    : undefined;
  if (!Ctx) return null;
  if (!shared || shared.state === "closed") {
    try {
      shared = new Ctx();
    } catch {
      return null;
    }
  }
  // На iPhone контекст стартует «на паузе» до касания — звонок принимают касанием, этого хватает.
  if (shared.state === "suspended") void shared.resume().catch(() => {});
  return shared;
}

/** Речь 0.02–0.3 RMS → 0…1 для рисования (корень — тихую речь тоже видно). */
export function levelOf(value: number): number {
  return Math.min(1, Math.sqrt(Math.max(0, value) / 0.25));
}

export function useVoiceLevel(
  stream: MediaStream | null,
  targets: RefObject<HTMLElement | null>[],
  enabled = true,
): boolean {
  const [speaking, setSpeaking] = useState(false);
  const track = enabled ? stream?.getAudioTracks?.()[0] ?? null : null;

  useEffect(() => {
    const paint = (level: number) => {
      for (const ref of targets) ref.current?.style.setProperty("--qz-level", level.toFixed(3));
    };
    if (!track) {
      paint(0);
      setSpeaking(false);
      return;
    }
    const ctx = audioContext();
    if (!ctx) return;
    let source: MediaStreamAudioSourceNode;
    try {
      source = ctx.createMediaStreamSource(new MediaStream([track]));
    } catch {
      return;
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const gate = new SpeakingGate();
    let smooth = 0;
    let last = false;
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      const value = rms(samples);
      const on = gate.update(value, performance.now());
      // Быстро вверх, плавно вниз — корона «дышит», а не дёргается.
      const target = on ? levelOf(value) : 0;
      smooth = target > smooth ? target : smooth * 0.82 + target * 0.18;
      paint(smooth);
      if (on !== last) {
        last = on;
        setSpeaking(on);
      }
    }, TICK_MS);
    return () => {
      clearInterval(timer);
      source.disconnect();
      paint(0);
      setSpeaking(false);
    };
    // targets — стабильные ref'ы компонента.
  }, [track]);

  return speaking;
}
