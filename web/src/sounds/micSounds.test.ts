import { expect, it, vi } from "vitest";
import { MIC_OFF_HZ, MIC_ON_HZ, synthMicSound } from "./micSounds";

it("blips down to A when the mic turns off and up to D when it turns on", () => {
  const settled: number[] = [];
  const started: number[] = [];
  const node = () => ({ connect: vi.fn().mockReturnThis() });
  const context = {
    createDelay: () => ({ ...node(), delayTime: { value: 0 } }),
    createBiquadFilter: () => ({ ...node(), frequency: { value: 0 }, Q: { value: 0 }, type: "" }),
    createOscillator: () => ({
      ...node(),
      frequency: { setValueAtTime: (value: number) => started.push(value), exponentialRampToValueAtTime: (value: number) => settled.push(value) },
      start: vi.fn(),
      stop: vi.fn(),
    }),
    createGain: () => ({ ...node(), gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }),
  } as unknown as BaseAudioContext;
  const output = node() as unknown as AudioNode;
  synthMicSound(context, output, false, 1);
  expect(settled[0]).toBe(MIC_OFF_HZ);
  expect(started[0]).toBeGreaterThan(MIC_OFF_HZ);
  settled.length = 0;
  started.length = 0;
  synthMicSound(context, output, true, 1);
  expect(settled[0]).toBe(MIC_ON_HZ);
  expect(started[0]).toBeLessThan(MIC_ON_HZ);
});
