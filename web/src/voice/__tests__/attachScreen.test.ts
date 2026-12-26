import { describe, expect, it, vi } from "vitest";
import type { Track } from "livekit-client";
import { attachScreen } from "../attachScreen";

function track() {
  return { attach: vi.fn(), detach: vi.fn(), isAdaptiveStream: true, observeElementInfo: vi.fn(), stopObservingElementInfo: vi.fn() };
}

describe("attachScreen", () => {
  it("leaves a video of this page to LiveKit", () => {
    const t = track(), el = document.createElement("video");
    attachScreen(t as unknown as Track, el)();
    expect(t.observeElementInfo).not.toHaveBeenCalled();
    expect(t.detach).toHaveBeenCalledWith(el);
  });

  it("reports a video in another window as visible, so the server keeps sending it", () => {
    const t = track();
    const view = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const el = { ownerDocument: { defaultView: view }, clientWidth: 1920, clientHeight: 1080 } as unknown as HTMLVideoElement;
    const stop = attachScreen(t as unknown as Track, el);
    const info = t.observeElementInfo.mock.calls[0][0];
    expect([info.visible, info.pictureInPicture, info.width(), info.height()]).toEqual([true, true, 1920, 1080]);
    stop();
    expect(t.stopObservingElementInfo).toHaveBeenCalledWith(info);
    expect(t.detach).toHaveBeenCalledWith(el);
  });
});
