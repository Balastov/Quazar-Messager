import { expect, it, vi } from "vitest";
import { MIC_OFF_HZ, MIC_ON_HZ, synthMicSound } from "./micSounds";

it("plucks A3 when the mic turns off and A4, an octave higher, when it turns on", () => {
  const started: number[] = [];
  const node = () => ({ connect: vi.fn().mockReturnThis() });
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
  const context = {
    createPeriodicWave: vi.fn(() => ({})),
    createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param(), type: "" }),
    createOscillator: () => ({
      ...node(),
      setPeriodicWave: vi.fn(),
      frequency: { setValueAtTime: (value: number) => started.push(value) },
      start: vi.fn(),
      stop: vi.fn(),
    }),
    createGain: () => ({ ...node(), gain: param() }),
  } as unknown as BaseAudioContext;
  const output = node() as unknown as AudioNode;
  synthMicSound(context, output, false, 1);
  const off = started.splice(0);
  synthMicSound(context, output, true, 1);
  const on = started.splice(0);
  expect(off.every((f) => Math.abs(f / MIC_OFF_HZ - 1) < 0.01)).toBe(true);
  expect(on.every((f) => Math.abs(f / MIC_ON_HZ - 1) < 0.01)).toBe(true);
  expect(MIC_ON_HZ / MIC_OFF_HZ).toBe(2);
});
