/**
 * Звуки своего микрофона: щипок клавесина, без ревера и эха. Выключили — ля малой октавы (A3),
 * включили — ля первой (A4), октавой выше. Синтез через Web Audio API.
 */
import { getCtx } from "../notifications/sound";
import { useUiStore } from "../store/ui";

/** Ля малой октавы (A3) — микрофон выключили. */
export const MIC_OFF_HZ = 220;
/** Ля первой октавы (A4) — микрофон включили: октавой выше выключения. */
export const MIC_ON_HZ = 440;

/** Спектр струны, защипнутой пером у края (1/8 длины): гармоники ~1/n, восьмая выпадает. */
const HARMONICS = 16;
const PLUCK_POINT = 1 / 8;
let harpsichordWave: { ctx: BaseAudioContext; wave: PeriodicWave } | null = null;

function waveFor(ctx: BaseAudioContext): PeriodicWave {
  if (harpsichordWave?.ctx === ctx) return harpsichordWave.wave;
  const real = new Float32Array(HARMONICS + 1);
  const imag = new Float32Array(HARMONICS + 1);
  for (let n = 1; n <= HARMONICS; n++) imag[n] = Math.abs(Math.sin(Math.PI * n * PLUCK_POINT)) / n;
  const wave = ctx.createPeriodicWave(real, imag);
  harpsichordWave = { ctx, wave };
  return wave;
}

/**
 * Щипок клавесина: мгновенная атака, яркое начало, которое быстро темнеет (фильтр закрывается),
 * и короткий спад. Два голоса с расстройкой в несколько центов — «хор» двух струн одного регистра.
 */
function pluck(ctx: BaseAudioContext, out: AudioNode, t: number, freq: number, peak: number) {
  const decay = 0.42;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = 0.7;
  filter.frequency.setValueAtTime(Math.min(freq * 14, 9000), t);
  filter.frequency.exponentialRampToValueAtTime(freq * 2.5, t + 0.25);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(peak, t + 0.002);
  gain.gain.exponentialRampToValueAtTime(peak * 0.35, t + 0.06);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  filter.connect(gain).connect(out);
  for (const cents of [-3, 3]) {
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(waveFor(ctx));
    osc.frequency.setValueAtTime(freq * 2 ** (cents / 1200), t);
    osc.connect(filter);
    osc.start(t);
    osc.stop(t + decay + 0.05);
  }
}

/** Собрать звук в любом контексте (в том числе OfflineAudioContext — для проверки). */
export function synthMicSound(ctx: BaseAudioContext, out: AudioNode, on: boolean, at: number): void {
  // Высокая нота на слух ярче — играем её чуть тише.
  pluck(ctx, out, at, on ? MIC_ON_HZ : MIC_OFF_HZ, on ? 0.09 : 0.11);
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
