import { AxiosError, type AxiosResponse } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../store/voice", () => ({ roomMediaForRecording: () => ({ audio: [], screens: [] }) }));

import { baseMime, buildMedia, chooseType, ChunkUploader, fitRect, frameGate, recordingLabel, type RecordingKind } from "../meetingRecorder";
import { durationText, keptUntil, recordingWhen } from "../../components/constellation/recordingText";

function refused(status: number, detail?: unknown) {
  return new AxiosError("refused", "ERR_BAD_REQUEST", undefined, undefined, {
    status,
    data: detail === undefined ? {} : { detail },
  } as AxiosResponse);
}

const offline = () => new AxiosError("Network Error", "ERR_NETWORK");
const blob = (text: string) => new Blob([text]);
const noWait = () => Promise.resolve();

describe("ChunkUploader", () => {
  it("sends chunks in order with their own numbers per kind", async () => {
    const sent: [RecordingKind, number, number][] = [];
    const up = new ChunkUploader(async (kind, seq, data) => void sent.push([kind, seq, data.size]), vi.fn(), noWait);
    up.push("video", blob("aaaa"));
    up.push("audio", blob("b"));
    up.push("video", blob("cc"));
    up.push("video", blob("")); // пустой кусок — не шлём
    await up.drain();
    expect(sent).toEqual([["video", 0, 4], ["audio", 0, 1], ["video", 1, 2]]);
    expect(up.pending).toBe(0);
  });

  it("retries the same chunk while there is no connection", async () => {
    let fails = 2;
    const sent: number[] = [];
    const up = new ChunkUploader(async (_kind, seq) => {
      if (fails-- > 0) throw offline();
      sent.push(seq);
    }, vi.fn(), noWait);
    up.push("audio", blob("x"));
    up.push("audio", blob("y"));
    await up.drain();
    expect(sent).toEqual([0, 1]);
  });

  it("stops with the server's reason when it refuses", async () => {
    const onDead = vi.fn();
    const up = new ChunkUploader(async () => {
      throw refused(507, "На сервере закончилось место — запись остановлена и сохранена");
    }, onDead, noWait);
    up.push("video", blob("x"));
    await up.drain();
    expect(up.dead).toBe(true);
    expect(onDead).toHaveBeenCalledWith("На сервере закончилось место — запись остановлена и сохранена");
    up.push("video", blob("late"));
    expect(up.pending).toBe(0);
  });

  it("treats a gap reply as stopped and gives up on the tail after the drain timeout", async () => {
    const gap = vi.fn();
    const first = new ChunkUploader(async () => { throw refused(409, { expected: 3 }); }, gap, noWait);
    first.push("video", blob("x"));
    await first.drain();
    expect(gap).toHaveBeenCalledWith("Запись остановлена");

    let now = 0;
    const tail = vi.fn();
    const second = new ChunkUploader(async () => { throw offline(); }, tail, async () => { now += 20_000; }, () => now);
    second.push("audio", blob("x"));
    await second.drain(60_000);
    expect(tail).toHaveBeenCalledWith(expect.stringContaining("Не удалось дослать"));
  });
});

describe("pause", () => {
  it("asks the server with an empty chunk while paused and stops if the recording is gone", async () => {
    const sent: [RecordingKind, number, number][] = [];
    let stopped = false;
    const onDead = vi.fn();
    const up = new ChunkUploader(async (kind, seq, data) => {
      if (stopped) throw refused(409, "Запись остановил модератор — то, что успело записаться, сохранено в чате комнаты");
      sent.push([kind, seq, data.size]);
    }, onDead, noWait);
    up.push("audio", blob("a"));
    await up.drain();
    await up.probe();
    // Пустой кусок с очередным номером: сервер его не пишет, только отвечает, идёт ли запись.
    expect(sent).toEqual([["audio", 0, 1], ["audio", 1, 0]]);
    stopped = true;
    await up.probe();
    expect(up.dead).toBe(true);
    expect(onDead).toHaveBeenCalledWith("Запись остановил модератор — то, что успело записаться, сохранено в чате комнаты");
  });

  it("keeps quiet when there is no connection for the probe", async () => {
    const onDead = vi.fn();
    const up = new ChunkUploader(async () => { throw offline(); }, onDead, noWait);
    await up.probe();
    expect(up.dead).toBe(false);
    expect(onDead).not.toHaveBeenCalled();
  });
});

describe("recording helpers", () => {
  it("picks the first supported type and stores its base mime", () => {
    const type = chooseType(["video/webm;codecs=vp9", "video/webm", "video/mp4"], (t) => t !== "video/webm;codecs=vp9");
    expect(type).toBe("video/webm");
    expect(chooseType(["a", "b"], () => false)).toBeNull();
    expect(baseMime("video/webm;codecs=vp8,opus")).toBe("video/webm");
  });

  it("letterboxes a screen into its slot", () => {
    expect(fitRect(1920, 1080, 0, 0, 1280, 720)).toEqual([0, 0, 1280, 720]);
    // Два экрана рядом: каждый в половине кадра, по центру по высоте.
    expect(fitRect(1920, 1080, 640, 0, 640, 720)).toEqual([640, 180, 640, 360]);
    expect(fitRect(1000, 2000, 0, 0, 1280, 720)).toEqual([460, 0, 360, 720]);
  });

  it("labels and describes recordings in local time", () => {
    const start = new Date(2026, 10, 21, 14, 5);
    expect(recordingLabel(start)).toBe("21.11 14:05");
    const end = new Date(2026, 10, 21, 15, 17);
    expect(recordingWhen({ started_at: start.toISOString(), ended_at: end.toISOString() })).toBe(
      "21.11, 14:05–15:17 · 1 ч 12 мин"
    );
    expect(recordingWhen({ started_at: start.toISOString(), ended_at: null })).toBe("21.11, с 14:05");
    expect(durationText(30_000)).toBe("меньше минуты");
    expect(durationText(2 * 3600_000)).toBe("2 ч");
    expect(keptUntil(start.toISOString())).toBe("до 19.02");
  });
});

describe("recording canvas", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  // Вне страницы кадры показа экрана копятся в памяти без предела (чёрный экран на Windows 25.12.2026).
  it("lives on the page while recording and leaves it afterwards", () => {
    const stream = { getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] };
    vi.stubGlobal("MediaStream", class {});
    vi.stubGlobal("Worker", class { postMessage() {} terminate() {} });
    vi.stubGlobal("AudioContext", class {
      resume = async () => {};
      close = async () => {};
      createMediaStreamDestination = () => ({ stream });
    });
    const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
    const before = { getContext: proto.getContext, captureStream: proto.captureStream };
    proto.getContext = () => null;
    proto.captureStream = () => stream;
    try {
      const media = buildMedia("Комната");
      expect(document.querySelectorAll("canvas")).toHaveLength(1);
      media.teardown();
      expect(document.querySelectorAll("canvas")).toHaveLength(0);
    } finally {
      Object.assign(proto, before);
    }
  });

  it("keeps only a few frames waiting for the graphics card", async () => {
    let out!: ReadableStreamDefaultController<{ close(): void }>;
    vi.stubGlobal("MediaStreamTrackProcessor", class { readable = new ReadableStream({ start(c) { out = c; } }); });
    let now = 0;
    const close = vi.fn();
    const gate = frameGate({} as MediaStreamTrack, () => now);
    const tick = (n: number) => Array.from({ length: n }, () => gate.ready());
    expect(tick(5)).toEqual([true, true, true, true, false]);
    out.enqueue({ close });
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    expect(tick(2)).toEqual([true, false]);
    now = 2000; // кадры пропали — запись не замирает
    expect(tick(5)).toEqual([true, true, true, true, false]);
    gate.stop();
  });

  it("draws every tick where the browser cannot report finished frames", () => {
    vi.stubGlobal("MediaStreamTrackProcessor", undefined);
    const gate = frameGate({} as MediaStreamTrack);
    expect([gate.ready(), gate.ready()]).toEqual([true, true]);
  });
});
