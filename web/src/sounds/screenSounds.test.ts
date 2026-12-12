import { expect, it, vi } from "vitest";
import { synthStarSound } from "./starSounds";

it("plays screen-share triads up and down with 0.36-second steps", () => {
  const notes: { time: number; frequency: number }[] = [];
  let currentFrequency = 0;
  const node = () => ({ connect: vi.fn().mockReturnThis() });
  const context = {
    createOscillator: () => ({
      ...node(),
      frequency: { setValueAtTime: (value: number) => { currentFrequency = value; } },
      start: (time: number) => notes.push({ time, frequency: currentFrequency }),
      stop: vi.fn(),
    }),
    createGain: () => ({ ...node(), gain: {
      setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(),
    } }),
  } as unknown as BaseAudioContext;
  const output = node() as unknown as AudioNode;
  synthStarSound(context, output, "screenOn", 1);
  expect(notes.filter((_, index) => index % 2 === 0).map((note) => ({...note, time: Number(note.time.toFixed(2))}))).toEqual([
    { time: 1, frequency: 523.25 },
    { time: 1.36, frequency: 659.25 },
    { time: 1.72, frequency: 783.99 },
  ]);
  notes.length = 0;
  synthStarSound(context, output, "screenOff", 1);
  expect(notes.filter((_, index) => index % 2 === 0).map((note) => note.frequency))
    .toEqual([783.99, 659.25, 523.25]);
});
