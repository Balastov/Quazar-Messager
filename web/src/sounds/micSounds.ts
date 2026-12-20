/**
 * Звуки своего микрофона: глухой «буп» при выключении (ля) и при включении (ре, выше).
 * Разные ноты, чтобы на слух было понятно, что произошло. Синтез через Web Audio API.
 */
import { getCtx } from "../notifications/sound";
import { useUiStore } from "../store/ui";

/** Ля малой октавы (A3) — микрофон выключили. */
export const MIC_OFF_HZ = 220;
/** Ре первой октавы (D4) — микрофон включили: на кварту выше, звучит «вверх». */
export const MIC_ON_HZ = 293.66;

/**
 * Глухой «буп»: синус с коротким «подкатом» сверху на ноту (даёт мягкое «б»), тихая вторая
 * гармоника (чтобы было слышно и в маленьких динамиках ноутбука) и фильтр, срезающий звон.
 */
function boop(ctx: BaseAudioContext, out: AudioNode, t: number, freq: number) {
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 1100;
  filter.Q.value = 0.5;
  filter.connect(out);

  const parts = [
    { mult: 1, peak: 0.32, decay: 0.16 },
    { mult: 2, peak: 0.08, decay: 0.07 },
  ];
  for (const p of parts) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    const f = freq * p.mult;
    osc.frequency.setValueAtTime(f * 1.35, t);
    osc.frequency.exponentialRampToValueAtTime(f, t + 0.03);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(p.peak, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.006 + p.decay);
    osc.connect(gain).connect(filter);
    osc.start(t);
    osc.stop(t + 0.006 + p.decay + 0.05);
  }
}

/** Собрать звук в любом контексте (в том числе OfflineAudioContext — для проверки). */
export function synthMicSound(ctx: BaseAudioContext, out: AudioNode, on: boolean, at: number): void {
  boop(ctx, out, at, on ? MIC_ON_HZ : MIC_OFF_HZ);
}

/**
 * Сыграть «буп» микрофона: on — включили, иначе выключили. Только на свои нажатия (кнопка,
 * клавиша, оверлей); «Не беспокоить» не глушит — это отклик на собственное действие.
 * force — для кнопок «Прослушать» в настройках.
 */
export function playMicSound(on: boolean, { force = false }: { force?: boolean } = {}): void {
  if (!force && !useUiStore.getState().micSounds) return;
  const ctx = getCtx();
  if (!ctx) return;
  const play = () => {
    if (ctx.state !== "running") return;
    try {
      synthMicSound(ctx, ctx.destination, on, ctx.currentTime + 0.01);
    } catch {
      // Старый браузер без нужных узлов — без звука.
    }
  };
  if (ctx.state === "suspended") void ctx.resume().then(play).catch(() => {});
  else play();
}
