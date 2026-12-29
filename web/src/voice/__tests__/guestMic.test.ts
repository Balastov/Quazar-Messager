import { beforeEach, describe, expect, it, vi } from "vitest";

const denoise = vi.hoisted(() => ({ on: true, create: vi.fn(), browser: vi.fn(async () => {}) }));
vi.mock("../../calls/noiseSuppression", () => ({
  NoiseSuppressedMic: { create: denoise.create },
  getNoiseSuppressionPref: () => denoise.on,
  isNoiseSuppressionSupported: () => true,
  setBrowserNoiseSuppression: denoise.browser,
}));
const devices = vi.hoisted(() => ({ getMicrophone: vi.fn() }));
vi.mock("../../calls/devices", () => devices);
const { GuestMic } = await import("../guestMic");

const rawTrack = (name: string) => ({ name, readyState: "live", stop: vi.fn(), addEventListener: vi.fn() });
const clean = (name: string) => ({ track: { name }, close: vi.fn(), setEnabled: vi.fn(), onFailed: null as null | (() => void) });
function fakeRoom() {
  let pub: any = null;
  const local = {
    permissions: { canPublish: true, canPublishSources: [2] },
    getTrackPublication: () => pub ?? undefined,
    publishTrack: vi.fn(async () => (pub = { mute: vi.fn(async () => {}), unmute: vi.fn(async () => {}), audioTrack: { replaceTrack: vi.fn(async () => {}) } })),
  };
  return { room: { localParticipant: local } as any, local, pub: () => pub };
}

describe("GuestMic", () => {
  let raws: ReturnType<typeof rawTrack>[];
  let cleans: ReturnType<typeof clean>[];
  beforeEach(() => {
    raws = []; cleans = []; denoise.on = true;
    devices.getMicrophone.mockReset().mockImplementation(async () => {
      const raw = rawTrack(`raw${raws.length}`); raws.push(raw);
      return { getAudioTracks: () => [raw] };
    });
    denoise.create.mockReset().mockImplementation(async () => { const c = clean(`clean${cleans.length}`); cleans.push(c); return c; });
  });

  it("publishes the denoised microphone once and then only mutes it", async () => {
    const { room, local, pub } = fakeRoom();
    const mic = new GuestMic(room);
    await mic.setEnabled(true); await mic.setEnabled(false); await mic.setEnabled(true);
    expect(local.publishTrack).toHaveBeenCalledOnce();
    expect(local.publishTrack).toHaveBeenCalledWith({ name: "clean0" }, expect.objectContaining({ source: "microphone" }));
    expect(pub().mute).toHaveBeenCalledOnce(); expect(pub().unmute).toHaveBeenCalledOnce();
  });

  it("switches to the chosen device on the fly and releases the old one", async () => {
    const { room, pub } = fakeRoom();
    const mic = new GuestMic(room);
    await mic.setEnabled(true); await mic.replace();
    expect(pub().audioTrack.replaceTrack).toHaveBeenCalledWith({ name: "clean1" }, true);
    expect(raws[0].stop).toHaveBeenCalled(); expect(cleans[0].close).toHaveBeenCalled();
    expect(raws[1].stop).not.toHaveBeenCalled();
  });

  it("falls back to the plain microphone when suppression fails", async () => {
    const { room, pub } = fakeRoom();
    const mic = new GuestMic(room);
    await mic.setEnabled(true);
    cleans[0].onFailed!();
    expect(pub().audioTrack.replaceTrack).toHaveBeenCalledWith(raws[0], true);
  });

  it("releases a microphone that arrives after leaving", async () => {
    const { room, local } = fakeRoom();
    const mic = new GuestMic(room);
    const starting = mic.setEnabled(true);
    mic.close();
    await starting;
    expect(raws[0].stop).toHaveBeenCalled(); expect(local.publishTrack).not.toHaveBeenCalled();
  });
});
