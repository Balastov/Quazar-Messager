/**
 * Звуки своего микрофона: «калимба в вате» — тёплый приглушённый щипок деревянного язычка, без
 * ревера и эха. Выключили — ля малой октавы (A3), включили — ля первой (A4), октавой выше.
 * Синтез через Web Audio API.
 */
import { getCtx } from "../notifications/sound";
import { useUiStore } from "../store/ui";

/** Ля малой октавы (A3) — микрофон выключили. */
export const MIC_OFF_HZ = 220;
/** Ля первой октавы (A4) — микрофон включили: октавой выше выключения. */
export const MIC_ON_HZ = 440;

function partial(ctx: BaseAudioContext, out: AudioNode, t: number, freq: number, peak: number, attack: number, decay: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(peak, t + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  osc.connect(gain).connect(out);
  osc.start(t);
  osc.stop(t + attack + decay + 0.05);
}

/**
 * Щипок калимбы: основной тон, тихая октава и короткий негармоничный обертон язычка (×5,4) —
 * он даёт «деревянный» щипок. Всё через фильтр 1 кГц, чтобы не звенело.
 */
function kalimba(ctx: BaseAudioContext, out: AudioNode, t: number, freq: number, peak: number) {
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 1000;
  filter.Q.value = 0.5;
  filter.connect(out);
  partial(ctx, filter, t, freq, peak, 0.004, 0.28);
  partial(ctx, filter, t, freq * 2, peak * 0.1, 0.003, 0.08);
  partial(ctx, filter, t, freq * 5.4, peak * 0.08, 0.002, 0.03);
}

/** Собрать звук в любом контексте (в том числе OfflineAudioContext — для проверки). */
export function synthMicSound(ctx: BaseAudioContext, out: AudioNode, on: boolean, at: number): void {
  // Высокая нота на слух ярче — играем её чуть тише.
  kalimba(ctx, out, at, on ? MIC_ON_HZ : MIC_OFF_HZ, on ? 0.15 : 0.2);
}

/**
 * Сыграть звук микрофона: on — включили, иначе выключили. Только на свои нажатия (кнопка,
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
