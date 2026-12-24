import { describe, expect, it } from "vitest";
import { encodeFile, filePreview, parseFile, type FileRef } from "../file";
import { detectVideoMime, looksLikeVideo, videoMeta } from "../video";

const bytes = (head: number[] | string) => {
  const out = new Uint8Array(32);
  if (typeof head === "string") out.set([...head].map((c) => c.charCodeAt(0)));
  else out.set(head);
  return out;
};

const thumb = {
  id: "0b6f1b8e-2a3c-4d5e-8f90-1234567890ac",
  key: "a2V5",
  mime: "image/jpeg" as const,
  w: 480,
  h: 270,
  size: 20000,
};

const ref: FileRef = {
  id: "0b6f1b8e-2a3c-4d5e-8f90-1234567890ab",
  key: "a2V5",
  name: "ScreenRecording.mov",
  mime: "video/quicktime",
  size: 8_000_000,
  video: { w: 1920, h: 1080, dur: 42.5, thumb },
};

describe("detectVideoMime", () => {
  it("recognizes MP4/MOV and WebM by signature", () => {
    expect(detectVideoMime(bytes("\0\0\0\x20ftypisom"))).toBe("video/mp4");
    expect(detectVideoMime(bytes("\0\0\0\x14ftypqt  "))).toBe("video/mp4");
    expect(detectVideoMime(bytes("\0\0\0\x08wide"))).toBe("video/mp4");
    expect(detectVideoMime(bytes([0x1a, 0x45, 0xdf, 0xa3]))).toBe("video/webm");
  });

  it("rejects everything else", () => {
    expect(detectVideoMime(bytes("<html><script>"))).toBeNull();
    expect(detectVideoMime(bytes([0xff, 0xd8, 0xff]))).toBeNull();
    expect(detectVideoMime(new Uint8Array(4))).toBeNull();
  });
});

describe("video files", () => {
  it("guesses video by name or type", () => {
    expect(looksLikeVideo({ name: "clip.MP4" })).toBe(true);
    expect(looksLikeVideo({ name: "clip", mime: "video/webm" })).toBe(true);
    expect(looksLikeVideo({ name: "report.pdf", mime: "application/pdf" })).toBe(false);
  });

  it("round-trips video meta inside FILE1", () => {
    expect(parseFile(encodeFile(ref))).toEqual(ref);
  });

  it("keeps old files without video meta as they were", () => {
    const { video: _video, ...plain } = ref;
    expect(parseFile(encodeFile(plain))).toEqual(plain);
  });

  it("drops broken meta and a broken cover, not the file", () => {
    expect(parseFile(encodeFile({ ...ref, video: { w: 0, h: 10, dur: 1 } }))?.video).toBeUndefined();
    const noCover = parseFile(encodeFile({ ...ref, video: { ...ref.video!, thumb: { ...thumb, id: "../x" } } }));
    expect(noCover?.video).toEqual({ w: 1920, h: 1080, dur: 42.5 });
    expect(videoMeta({ w: 10, h: 10, dur: "x" })).toEqual({ w: 10, h: 10, dur: 0 });
  });

  it("keeps the round mark only when it is exactly true", () => {
    const round = { ...ref, video: { ...ref.video!, dur: 12, round: true } };
    expect(parseFile(encodeFile(round))).toEqual(round);
    expect(filePreview(round)).toBe("🎬 Кружок 0:12");
    expect(videoMeta({ w: 10, h: 10, dur: 1, round: "yes" })).toEqual({ w: 10, h: 10, dur: 1 });
  });

  it("shows a film icon in previews", () => {
    expect(filePreview(ref)).toBe("🎬 ScreenRecording.mov");
    expect(filePreview({ name: "a.pdf" })).toBe("📎 a.pdf");
  });
});
