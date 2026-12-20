/**
 * Звуки своего микрофона: мягкий «блип» локатора с лёгким эхом — выключили в ля малой октавы
 * (вниз), включили в ля первой (вверх). Разные октавы и направление свипа, чтобы на слух было понятно, что произошло.
 * Синтез через Web Audio API.
 */
import { getCtx } from "../notifications/sound";
import { useUiStore } from "../store/ui";

/** Ля малой октавы (A3) — микрофон выключили: свип сверху вниз на ноту. */
export const MIC_OFF_HZ = 220;
/** Ля первой октавы (A4) — микрофон включили: свип снизу вверх на ноту, на октаву выше выключения. */
export const MIC_ON_HZ = 440;

/** Короткое эхо локатора: задержка с затуханием и приглушёнными верхами. */
function sonarEcho(ctx: BaseAudioContext, out: AudioNode): AudioNode {
  const input = ctx.createGain();
  const delay = ctx.createDelay(1);
  const fb = ctx.createGain();
  const damp = ctx.createBiquadFilter();
  delay.delayTime.value = 0.11;
  fb.gain.value = 0.22;
  damp.type = "lowpass";
  damp.frequency.value = 1400;
  input.connect(out);
  input.connect(delay);
  delay.connect(damp).connect(fb).connect(delay);
  fb.connect(out);
  // Петля задержки сама не исчезнет — разбираем, когда эхо стихло.
  if (typeof setTimeout !== "undefined") {
    setTimeout(() => {
      input.disconnect();
      fb.disconnect();
    }, 2000);
  }
  return input;
}

/**
 * «Блип»: чистый синус с плавной атакой (без щелчка и «удара») и долгим мягким спадом; высота
 * за 70 мс подъезжает к ноте снизу (вкл) или сверху (выкл).
 */
function blip(ctx: BaseAudioContext, out: AudioNode, t: number, freq: number, up: boolean) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq * (up ? 0.84 : 1.19), t);
  osc.frequency.exponentialRampToValueAtTime(freq, t + 0.07);
  // Высокая нота на слух громче и ярче: включение тише и с более плавной атакой, чтобы не звенело.
  const attack = up ? 0.045 : 0.03;
  const decay = 0.26;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(up ? 0.09 : 0.13, t + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  osc.connect(gain).connect(sonarEcho(ctx, out));
  osc.start(t);
  osc.stop(t + attack + decay + 0.05);
}

/** Собрать звук в любом контексте (в том числе OfflineAudioContext — для проверки). */
export function synthMicSound(ctx: BaseAudioContext, out: AudioNode, on: boolean, at: number): void {
  blip(ctx, out, at, on ? MIC_ON_HZ : MIC_OFF_HZ, on);
}

/**
 * Сыграть «блип» микрофона: on — включили, иначе выключили. Только на свои нажатия (кнопка,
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
