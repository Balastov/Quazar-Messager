import { expect, it, vi } from "vitest";
import { MIC_OFF_HZ, MIC_ON_HZ, synthMicSound } from "./micSounds";

it("boops in A when the mic turns off and in D when it turns on", () => {
  const settled: number[] = [];
  const node = () => ({ connect: vi.fn().mockReturnThis() });
  const context = {
    createBiquadFilter: () => ({ ...node(), frequency: { value: 0 }, Q: { value: 0 }, type: "" }),
    createOscillator: () => ({
      ...node(),
      frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: (value: number) => settled.push(value) },
      start: vi.fn(),
      stop: vi.fn(),
    }),
    createGain: () => ({ ...node(), gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }),
  } as unknown as BaseAudioContext;
  const output = node() as unknown as AudioNode;
  synthMicSound(context, output, false, 1);
  expect(settled[0]).toBe(MIC_OFF_HZ);
  settled.length = 0;
  synthMicSound(context, output, true, 1);
  expect(settled[0]).toBe(MIC_ON_HZ);
  expect(MIC_OFF_HZ).toBe(220);
  expect(MIC_ON_HZ).toBeCloseTo(293.66);
});
