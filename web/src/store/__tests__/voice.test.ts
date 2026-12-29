import { beforeEach, describe, expect, it, vi } from "vitest";

const memoryStorage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
});

class FakeTrack extends EventTarget {
  enabled = true;
  stopped = false;
  muted = false;
  readyState: MediaStreamTrackState = "live";
  constructor(
    readonly id: string,
    readonly source = "microphone"
  ) {
    super();
  }
  getSettings(): MediaTrackSettings {
    return { deviceId: this.id };
  }
  /** Микрофон выдернули: браузер завершает трек. */
  unplug() {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
  get kind() { return this.source === "screen_share" || this.source === "camera" ? "video" : "audio"; }
  stop() {
    this.stopped = true;
  }
  async applyConstraints() {}
}

class FakePublication {
  isMuted = false;
  subscribed = true;
  audioTrack = { replaceTrack: vi.fn(async () => {}) };
  setSubscribed = vi.fn((enabled: boolean) => { this.subscribed = enabled; });
  constructor(
    readonly track: FakeTrack,
    readonly source: string
  ) {}
  async mute() {
    this.isMuted = true;
  }
  async unmute() {
    this.isMuted = false;
  }
}

class FakeRoom {
  static last: FakeRoom | null = null;
  handlers = new Map<string, ((...args: unknown[]) => void)[]>();
  canPlaybackAudio = true;
  state = "connected";
  remoteParticipants = new Map();
  published: FakePublication[] = [];
  // Сколько живых публикаций: published хранит и снятые — для проверок истории.
  live = new Set<FakePublication>();
  screenTracks: FakeTrack[] = [new FakeTrack("screen", "screen_share"), new FakeTrack("tab-audio", "screen_share_audio")];
  localParticipant = {
    identity: "me",
    name: "я",
    isSpeaking: false,
    isMicrophoneEnabled: true,
    permissions: { canPublish: true, canPublishSources: [2] } as { canPublish: boolean; canPublishSources?: number[] },
    get isScreenShareEnabled() {
      return false;
    },
    get isCameraEnabled() {
      return [...room().live].some((p) => p.source === "camera");
    },
    get trackPublications() {
      return new Map([...room().live].map((p, i) => [String(i), p]));
    },
    getTrackPublication: (source: string) => [...this.live].find((p) => p.source === source),
    publishTrack: vi.fn(async (track: FakeTrack, opts?: { source?: string }) => {
      const pub = new FakePublication(track, opts?.source ?? track.source);
      this.published.push(pub);
      this.live.add(pub);
      return pub;
    }),
    unpublishTrack: vi.fn(async (track: FakeTrack) => {
      const pub = [...this.live].find((p) => p.track === track);
      if (!pub) return;
      this.live.delete(pub);
      this.emit("LocalTrackUnpublished", pub);
    }),
    createScreenTracks: vi.fn(async () => this.screenTracks),
  };
  connect = vi.fn(async () => {});
  disconnect = vi.fn(async () => {});
  startAudio = vi.fn(async () => {});
  constructor(readonly options: Record<string, unknown>) {
    FakeRoom.last = this;
  }
  on(event: string, fn: (...args: unknown[]) => void) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]);
    return this;
  }
  off(event: string, fn: (...args: unknown[]) => void) {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter((h) => h !== fn));
    return this;
  }
  /** Сервер поменял права участника (как UpdateParticipant). */
  grant(sources: number[]) {
    this.localParticipant.permissions = { canPublish: sources.length > 0, canPublishSources: sources };
    this.emit("ParticipantPermissionsChanged", undefined, this.localParticipant);
  }
  removeAllListeners() {
    this.handlers.clear();
  }
  emit(event: string, ...args: unknown[]) {
    for (const fn of this.handlers.get(event) ?? []) fn(...args);
  }
}

const room = () => FakeRoom.last!;

vi.mock("livekit-client", () => ({
  Room: FakeRoom,
  RoomEvent: new Proxy({}, { get: (_t, name) => String(name) }),
  Track: { Source: { Camera: "camera", Microphone: "microphone", ScreenShare: "screen_share", ScreenShareAudio: "screen_share_audio" } },
  VideoPresets: { h180: { resolution: { width: 320, height: 180 } }, h360: { resolution: { width: 640, height: 360 } },
    h720: { resolution: { width: 1280, height: 720 }, encoding: { maxBitrate: 1_700_000, maxFramerate: 30 } } },
  ScreenSharePresets: { h1080fps15: { resolution: { width: 1920, height: 1080 }, encoding: { maxBitrate: 1, maxFramerate: 15 } } },
  DisconnectReason: { CLIENT_INITIATED: 1, DUPLICATE_IDENTITY: 2, PARTICIPANT_REMOVED: 4, ROOM_DELETED: 5 },
}));

class FakeDenoiser {
  static fail = false;
  static last: FakeDenoiser | null = null;
  track = new FakeTrack("denoised");
  enabled = true;
  closed = false;
  onFailed: ((reason: "silent" | "suspended") => void) | null = null;
  setEnabled(on: boolean) {
    this.enabled = on;
  }
  close() {
    this.closed = true;
  }
}

vi.mock("../../calls/noiseSuppression", () => ({
  getNoiseSuppressionPref: () => true,
  setNoiseSuppressionPref: () => {},
  isNoiseSuppressionSupported: () => true,
  preloadNoiseSuppression: () => Promise.resolve(new ArrayBuffer(0)),
  setBrowserNoiseSuppression: async () => {},
  NoiseSuppressedMic: {
    create: async () => {
      if (FakeDenoiser.fail) return null;
      FakeDenoiser.last = new FakeDenoiser();
      return FakeDenoiser.last;
    },
  },
}));

const joinPlanet = vi.fn(async () => ({ url: "wss://example.test/livekit", token: "tok", room: "planet-p1" }));
/** По умолчанию сервер выдаёт слот и права на экран. */
const startScreen = vi.fn(async () => {
  setTimeout(() => room().grant([2, 3, 4]), 0);
});
const stopScreen = vi.fn(async () => {});
/** Сервер выдаёт место камеры и право на неё. */
const startCamera = vi.fn(async () => {
  setTimeout(() => room().grant([2, 1]), 0);
});
const stopCamera = vi.fn(async () => {});
vi.mock("../../api/stars", () => ({
  starsApi: {
    joinPlanet: (...a: unknown[]) => joinPlanet(...(a as [])),
    startScreen: (...a: unknown[]) => startScreen(...(a as [])),
    stopScreen: (...a: unknown[]) => stopScreen(...(a as [])),
    startCamera: (...a: unknown[]) => startCamera(...(a as [])),
    stopCamera: (...a: unknown[]) => stopCamera(...(a as [])),
  },
}));

const sounds = vi.hoisted(() => ({ play: vi.fn(async () => {}), stopLost: vi.fn(), startLost: vi.fn() }));
vi.mock("../../sounds/starSounds", () => ({ playStarSound: sounds.play }));
vi.mock("../../notifications/sound", () => ({
  startConnectionLostTone: () => {
    sounds.startLost();
    return sounds.stopLost;
  },
}));

const callState = { phase: "idle" };
vi.mock("../call", () => ({ useCallStore: { getState: () => callState } }));

/** Стор Созвездия: только режим «Только слушать» Планеты p1. */
type StarsState = { details: Record<string, { channels: { id: string; listen_only?: boolean }[] }> };
const starsState: StarsState = { details: {} };
const starsListeners = new Set<(st: StarsState) => void>();
vi.mock("../stars", () => ({
  useStarsStore: {
    getState: () => starsState,
    subscribe: (fn: (st: StarsState) => void) => {
      starsListeners.add(fn);
      return () => starsListeners.delete(fn);
    },
  },
}));
function setListenOnly(on: boolean) {
  starsState.details = { s1: { channels: [{ id: "p1", listen_only: on }] } };
  starsListeners.forEach((fn) => fn(starsState));
}

let mic: FakeTrack;
let micDenied = false;
let micMissing = false;
let devices: { kind: string; deviceId: string; groupId: string; label: string }[] = [];
let micRequests = 0;
let camera: FakeTrack;
let cameraDenied = false;
vi.stubGlobal("navigator", {
  mediaDevices: {
    getDisplayMedia: vi.fn(async () => {
      let tracks = [...room().screenTracks];
      return { getTracks: () => tracks, getAudioTracks: () => tracks.filter((track) => track.kind === "audio"),
        getVideoTracks: () => tracks.filter((track) => track.kind === "video"),
        removeTrack: (track: FakeTrack) => { tracks = tracks.filter((value) => value !== track); } };
    }),
    getUserMedia: async (constraints?: MediaStreamConstraints) => {
      if (constraints?.video) {
        if (cameraDenied) throw new DOMException("denied", "NotAllowedError");
        camera = new FakeTrack("cam", "camera");
        return { getVideoTracks: () => [camera] };
      }
      micRequests++;
      if (micDenied) throw new DOMException("denied", "NotAllowedError");
      if (micMissing) throw new DOMException("no device", "NotFoundError");
      return { getAudioTracks: () => [mic] };
    },
    enumerateDevices: async () => devices,
  },
});

const { useVoiceStore } = await import("../voice");
const { useScreenAudio } = await import("../screenAudio");

beforeEach(async () => {
  await useVoiceStore.getState().leave();
  useScreenAudio.setState({ shareAudio: false, enabled: true, volume: 1 });
  vi.mocked(navigator.mediaDevices.getDisplayMedia).mockClear();
  useVoiceStore.setState({ notice: null, error: null, noiseSuppression: true });
  FakeRoom.last = null;
  FakeDenoiser.fail = false;
  micDenied = false;
  micMissing = false;
  devices = [{ kind: "audioinput", deviceId: "mic", groupId: "g-mic", label: "Микрофон" }];
  callState.phase = "idle";
  mic = new FakeTrack("mic");
  joinPlanet.mockClear();
  starsState.details = {};
  micRequests = 0;
  startScreen.mockClear();
  stopScreen.mockClear();
  startCamera.mockClear();
  stopCamera.mockClear();
  cameraDenied = false;
});

describe("voice store", () => {
  it("joins with a token and publishes the denoised microphone", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const room = FakeRoom.last!;
    expect(joinPlanet).toHaveBeenCalledWith("s1", "p1");
    expect(room.connect).toHaveBeenCalledWith("wss://example.test/livekit", "tok");
    expect(room.options.stopLocalTrackOnUnpublish).toBe(false);
    expect(room.published[0].track.id).toBe("denoised");
    const st = useVoiceStore.getState();
    expect(st.status).toBe("connected");
    expect(st.noiseActive).toBe(true);
    expect(st.peers.map((p) => p.userId)).toEqual(["me"]);
  });

  it("falls back to the plain microphone when RNNoise is unavailable", async () => {
    FakeDenoiser.fail = true;
    await useVoiceStore.getState().join("s1", "p1");
    expect(FakeRoom.last!.published[0].track.id).toBe("mic");
    expect(useVoiceStore.getState().noiseActive).toBe(false);
  });

  it("stays to listen when the microphone is denied", async () => {
    micDenied = true;
    await useVoiceStore.getState().join("s1", "p1");
    const st = useVoiceStore.getState();
    expect(st.status).toBe("connected");
    expect(st.micUnavailable).toBe(true);
    expect(st.micError).toMatch(/Разрешите/);
    expect(FakeRoom.last!.published).toHaveLength(0);
  });

  it("turns the microphone on later without leaving the planet", async () => {
    micDenied = true;
    await useVoiceStore.getState().join("s1", "p1");
    const room = FakeRoom.last!;

    micDenied = false;
    await useVoiceStore.getState().retryMic();
    const st = useVoiceStore.getState();
    expect(st.micUnavailable).toBe(false);
    expect(st.micError).toBeNull();
    expect(room.published[0].track.id).toBe("denoised");
    expect(FakeRoom.last).toBe(room);
  });

  it("refuses to join during a personal call", async () => {
    callState.phase = "active";
    await useVoiceStore.getState().join("s1", "p1");
    expect(joinPlanet).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().error).toBe("Сначала завершите звонок");
  });

  it("leaves cleanly and releases the microphone", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const room = FakeRoom.last!;
    await useVoiceStore.getState().leave();
    expect(room.disconnect).toHaveBeenCalled();
    expect(mic.stopped).toBe(true);
    expect(FakeDenoiser.last!.closed).toBe(true);
    expect(useVoiceStore.getState().status).toBe("idle");
    expect(useVoiceStore.getState().notice).toBeNull();
  });

  it("falls back to the plain microphone when RNNoise outputs silence", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const pub = FakeRoom.last!.published[0];
    const denoiser = FakeDenoiser.last!;

    denoiser.onFailed!("silent");
    expect(pub.audioTrack.replaceTrack).toHaveBeenCalledWith(mic, true);
    expect(denoiser.closed).toBe(true);
    const st = useVoiceStore.getState();
    expect(st.noiseActive).toBe(false);
    expect(st.notice).toMatch(/Шумоподавление не заработало/);
    expect(st.status).toBe("connected");
  });

  it("explains being removed by a moderator", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    FakeRoom.last!.emit("Disconnected", 4);
    await vi.waitFor(() => expect(useVoiceStore.getState().status).toBe("idle"));
    expect(useVoiceStore.getState().notice).toBe("Вас вывели с Планеты");
    expect(mic.stopped).toBe(true);
  });

  it("republishes the microphone after a moderator returns it", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const room = FakeRoom.last!;

    room.grant([]);
    expect(useVoiceStore.getState().serverMuted).toBe(true);
    // Нет MICROPHONE в списке источников — тоже выключен (так мьютят, не трогая показ экрана).
    room.grant([3, 4]);
    expect(useVoiceStore.getState().serverMuted).toBe(true);

    room.grant([2]);
    await vi.waitFor(() => expect(room.published).toHaveLength(2));
    expect(room.published[1].track.id).toBe("denoised");
    // Вернули право говорить — но включает микрофон сам человек.
    await vi.waitFor(() => expect(room.published[1].isMuted).toBe(true));
    expect(useVoiceStore.getState().serverMuted).toBe(false);
  });

  it("switches to another microphone without reconnecting", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const room = FakeRoom.last!;
    const pub = room.published[0];
    const oldMic = mic;
    const oldDenoiser = FakeDenoiser.last!;

    mic = new FakeTrack("usb-mic");
    await useVoiceStore.getState().switchMicrophone();
    const newDenoiser = FakeDenoiser.last!;
    expect(newDenoiser).not.toBe(oldDenoiser);
    expect(pub.audioTrack.replaceTrack).toHaveBeenCalledWith(newDenoiser.track, true);
    expect(oldMic.stopped).toBe(true);
    expect(oldDenoiser.closed).toBe(true);
    expect(room.published).toHaveLength(1); // не переподключались и не публиковали заново
    expect(FakeRoom.last).toBe(room);
  });

  it("switching planets leaves the previous one", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const first = FakeRoom.last!;
    await useVoiceStore.getState().join("s1", "p2");
    expect(first.disconnect).toHaveBeenCalled();
    expect(FakeRoom.last).not.toBe(first);
    expect(useVoiceStore.getState().channelId).toBe("p2");
  });
});

describe("screen share", () => {
  const sources = () => [...room().live].map((p) => p.source).sort();

  it("plays the start and stop triads for a completed local screen share", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    sounds.play.mockClear();
    await useVoiceStore.getState().startScreenShare();
    expect(sounds.play).toHaveBeenCalledWith("screenOn");
    await useVoiceStore.getState().stopScreenShare();
    expect(sounds.play).toHaveBeenLastCalledWith("screenOff");
  });

  it("unsubscribes only the chosen presenter's screen and sound, then restores them", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const video = new FakePublication(new FakeTrack("remote-video", "screen_share"), "screen_share");
    const audio = new FakePublication(new FakeTrack("remote-audio", "screen_share_audio"), "screen_share_audio");
    const presenter = {
      identity: "presenter",
      getTrackPublication: (source: string) => source === "screen_share" ? video : audio,
      get trackPublications() { return new Map([["video", video], ["audio", audio]]); },
      name: "Presenter",
      isSpeaking: false,
    };
    room().remoteParticipants.set("presenter", presenter);
    // Новые публикации тоже остаются отписанными, пока зритель их скрывает.
    useVoiceStore.getState().setScreenVisible("presenter", false);
    expect(video.setSubscribed).toHaveBeenCalledWith(false);
    expect(audio.setSubscribed).toHaveBeenCalledWith(false);
    expect(useVoiceStore.getState().hiddenScreens).toContain("presenter");
    room().emit("TrackPublished", video, presenter);
    expect(video.subscribed).toBe(false);
    useVoiceStore.getState().setScreenVisible("presenter", true);
    expect(video.subscribed).toBe(true);
    expect(audio.subscribed).toBe(true);
    expect(useVoiceStore.getState().hiddenScreens).toEqual([]);
    room().emit("TrackUnpublished", video, presenter);
    expect(sounds.play).toHaveBeenCalledWith("screenOn");
    expect(sounds.play).toHaveBeenCalledWith("screenOff");
  });

  it("publishes the screen only after the server grants the slot", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().startScreenShare("detail", true);
    expect(startScreen).toHaveBeenCalledWith("s1", "p1");
    expect(sources()).toEqual(["microphone", "screen_share", "screen_share_audio"]);
    const st = useVoiceStore.getState();
    expect(st.sharingScreen).toBe(true);
    expect(st.screenStarting).toBe(false);
    expect(st.screens).toEqual([expect.objectContaining({ userId: "me", isLocal: true })]);
  });

  it("explains a taken slot and releases the captured screen", async () => {
    startScreen.mockImplementationOnce(async () => {
      throw { isAxiosError: true, response: { status: 409, data: { detail: "Сейчас экран показывает Анна" } } };
    });
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().startScreenShare();
    expect(sources()).toEqual(["microphone"]);
    expect(room().screenTracks.every((t) => t.stopped)).toBe(true);
    expect(useVoiceStore.getState().notice).toBe("Сейчас экран показывает Анна");
    expect(useVoiceStore.getState().sharingScreen).toBe(false);
  });

  it("stays quiet when the person closes the screen picker", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    vi.mocked(navigator.mediaDevices.getDisplayMedia).mockRejectedValueOnce(new DOMException("x", "NotAllowedError"));
    await useVoiceStore.getState().startScreenShare();
    expect(startScreen).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().notice).toBeNull();
    expect(useVoiceStore.getState().screenStarting).toBe(false);
  });

  it("stops by itself: unpublishes, stops capture, frees the slot", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().startScreenShare();
    await useVoiceStore.getState().stopScreenShare();
    expect(sources()).toEqual(["microphone"]);
    expect(room().screenTracks.every((t) => t.stopped)).toBe(true);
    expect(stopScreen).toHaveBeenCalledWith("s1", "p1");
    expect(useVoiceStore.getState().notice).toBeNull();
    expect(useVoiceStore.getState().sharingScreen).toBe(false);
  });

  it("tells when a moderator stops the screen", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().startScreenShare();
    room().grant([2]);
    await vi.waitFor(() => expect(sources()).toEqual(["microphone"]));
    expect(room().screenTracks.every((t) => t.stopped)).toBe(true);
    expect(useVoiceStore.getState().notice).toBe("Модератор остановил ваш показ экрана");
    expect(useVoiceStore.getState().serverMuted).toBe(false);
  });

  it("stops the capture when leaving the planet", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().startScreenShare();
    const r = room();
    await useVoiceStore.getState().leave();
    expect(r.screenTracks.every((t) => t.stopped)).toBe(true);
  });

  it("is off by default and publishes the camera only after the server grants a place", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    expect(useVoiceStore.getState().cameraOn).toBe(false);
    await useVoiceStore.getState().toggleCamera();
    expect(startCamera).toHaveBeenCalledWith("s1", "p1");
    expect(sources()).toEqual(["camera", "microphone"]);
    const st = useVoiceStore.getState();
    expect(st.cameraOn).toBe(true);
    expect(st.cameraStarting).toBe(false);
    expect(st.cameras).toEqual([expect.objectContaining({ userId: "me", isLocal: true })]);
    expect(st.peers[0].cameraOn).toBe(true);
  });

  it("turns the camera off: unpublishes, releases the device and the place", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().toggleCamera();
    await useVoiceStore.getState().toggleCamera();
    expect(sources()).toEqual(["microphone"]);
    expect(camera.stopped).toBe(true);
    expect(stopCamera).toHaveBeenCalledWith("s1", "p1");
    expect(useVoiceStore.getState().cameraOn).toBe(false);
    expect(useVoiceStore.getState().notice).toBeNull();
  });

  it("explains a denied camera and does not take a place", async () => {
    cameraDenied = true;
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().toggleCamera();
    expect(startCamera).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().notice).toMatch(/Разрешите/);
    expect(useVoiceStore.getState().cameraStarting).toBe(false);
  });

  it("explains a full room and releases the captured camera", async () => {
    startCamera.mockImplementationOnce(async () => {
      throw { isAxiosError: true, response: { status: 409, data: { detail: "Камер уже 9 — подождите" } } };
    });
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().toggleCamera();
    expect(sources()).toEqual(["microphone"]);
    expect(camera.stopped).toBe(true);
    expect(useVoiceStore.getState().notice).toBe("Камер уже 9 — подождите");
    expect(useVoiceStore.getState().cameraOn).toBe(false);
  });

  it("tells when a moderator turns the camera off", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().toggleCamera();
    room().grant([2]);
    await vi.waitFor(() => expect(sources()).toEqual(["microphone"]));
    expect(camera.stopped).toBe(true);
    expect(useVoiceStore.getState().notice).toBe("Модератор выключил вашу камеру");
    expect(useVoiceStore.getState().cameraOn).toBe(false);
  });

  it("turns the camera off when it is unplugged and when leaving", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().toggleCamera();
    camera.unplug();
    await vi.waitFor(() => expect(useVoiceStore.getState().cameraOn).toBe(false));
    expect(stopCamera).toHaveBeenCalled();

    await useVoiceStore.getState().toggleCamera();
    const cam = camera;
    await useVoiceStore.getState().leave();
    expect(cam.stopped).toBe(true);
  });

  it("does not publish unexpected audio when sharing sound was declined", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().startScreenShare("detail", false);
    expect(sources()).toEqual(["microphone", "screen_share"]);
    expect(room().screenTracks.find((track) => track.source === "screen_share_audio")?.stopped).toBe(true);
    expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false, systemAudio: "exclude" }));
  });

  it("can mute and restore captured screen sound without muting the microphone", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    await useVoiceStore.getState().startScreenShare("detail", true);
    const audio = [...room().live].find((pub) => pub.source === "screen_share_audio")!;
    const microphone = [...room().live].find((pub) => pub.source === "microphone")!;
    expect(useVoiceStore.getState().screenAudioSharing).toBe(true);
    await useVoiceStore.getState().setScreenAudioSharing(false);
    expect(audio.isMuted).toBe(true);
    expect(microphone.isMuted).toBe(false);
    expect(useVoiceStore.getState().screenAudioSharing).toBe(false);
    await useVoiceStore.getState().setScreenAudioSharing(true);
    expect(audio.isMuted).toBe(false);
    expect(microphone.isMuted).toBe(false);
  });

  it("keeps the screen running and explains when the browser returns no audio", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    room().screenTracks = [new FakeTrack("screen", "screen_share")];
    await useVoiceStore.getState().startScreenShare("detail", true);
    expect(useVoiceStore.getState().sharingScreen).toBe(true);
    expect(useVoiceStore.getState().screenAudioSharing).toBe(false);
    expect(useVoiceStore.getState().notice).toContain("Браузер не отдал звук");
  });

  it("adds sound to a silent share without stopping it, and keeps the share if the picker is closed", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const old = new FakeTrack("screen", "screen_share");
    const media = new FakeTrack("old-media", "screen_share");
    const replaceTrack = vi.fn(async () => {});
    Object.assign(old, { mediaStreamTrack: media, replaceTrack });
    room().screenTracks = [old];
    await useVoiceStore.getState().startScreenShare("detail", true);

    vi.mocked(navigator.mediaDevices.getDisplayMedia).mockRejectedValueOnce(new DOMException("x", "NotAllowedError"));
    await useVoiceStore.getState().addScreenAudio();
    expect(useVoiceStore.getState()).toMatchObject({ sharingScreen: true, screenAudioSharing: false, screenStarting: false });
    expect(media.stopped).toBe(false);

    const picture = new FakeTrack("new-screen", "screen_share");
    room().screenTracks = [picture, new FakeTrack("sound", "screen_share_audio")];
    await useVoiceStore.getState().addScreenAudio();
    expect(sources()).toEqual(["microphone", "screen_share", "screen_share_audio"]);
    expect(replaceTrack).toHaveBeenCalledWith(picture, true);
    expect(media.stopped).toBe(true);
    expect(useVoiceStore.getState()).toMatchObject({ sharingScreen: true, screenAudioSharing: true, screenStarting: false });
  });
});

describe("listen-only planet", () => {
  it("never asks for the microphone", async () => {
    setListenOnly(true);
    await useVoiceStore.getState().join("s1", "p1");
    const room = FakeRoom.last!;
    expect(micRequests).toBe(0);
    expect(room.published).toHaveLength(0);
    room.grant([]);
    const st = useVoiceStore.getState();
    expect(st.listenOnly).toBe(true);
    expect(st.serverMuted).toBe(false); // это не мьют модератором
    expect(st.micUnavailable).toBe(false);
    await useVoiceStore.getState().retryMic();
    expect(micRequests).toBe(0);
  });

  it("releases the microphone when the planet becomes listen-only", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const denoiser = FakeDenoiser.last!;
    setListenOnly(true);
    FakeRoom.last!.grant([]);
    await vi.waitFor(() => expect(mic.stopped).toBe(true));
    expect(denoiser.closed).toBe(true);
    expect(useVoiceStore.getState().listenOnly).toBe(true);
    expect(useVoiceStore.getState().serverMuted).toBe(false);
  });

  it("gives the microphone back muted when listen-only is switched off", async () => {
    setListenOnly(true);
    await useVoiceStore.getState().join("s1", "p1");
    const room = FakeRoom.last!;
    setListenOnly(false);
    room.grant([2]);
    await vi.waitFor(() => expect(room.published).toHaveLength(1));
    await vi.waitFor(() => expect(room.published[0].isMuted).toBe(true));
    expect(micRequests).toBe(1);
    expect(useVoiceStore.getState().listenOnly).toBe(false);
  });
});

/** Минимальный DOM и WebAudio: элементы <audio> и узлы графа как простые объекты. */
class FakeAudioEl extends EventTarget {
  muted = false;
  volume = 1;
  autoplay = false;
  srcObject: unknown = null;
  removed = false;
  remove() {
    this.removed = true;
  }
  play = vi.fn(async () => {});
}
const createdAudio: FakeAudioEl[] = [];
const audioBox = { appendChild: () => {} };
vi.stubGlobal("document", {
  getElementById: () => audioBox,
  createElement: () => {
    const el = new FakeAudioEl();
    createdAudio.push(el);
    return el;
  },
  body: { appendChild: () => {} },
});
const node = () => ({ connect: (n: unknown) => n, disconnect: vi.fn() });
const gains: { gain: { setTargetAtTime: ReturnType<typeof vi.fn> } }[] = [];
class FakeAudioContext {
  state = "running";
  currentTime = 0;
  createMediaStreamSource = () => node();
  createGain = () => {
    const g = { ...node(), context: this, gain: { setTargetAtTime: vi.fn() } };
    gains.push(g);
    return g;
  };
  createWaveShaper = () => ({ ...node(), curve: null, oversample: "none" });
  createMediaStreamDestination = () => ({ ...node(), stream: {} });
  resume = async () => {};
  close = async () => {};
}
vi.stubGlobal("AudioContext", FakeAudioContext);
vi.stubGlobal("MediaStream", class {});

describe("peer volume", () => {
  function subscribe(userId: string, source = "microphone") {
    const el = new FakeAudioEl();
    const track = {
      kind: "audio",
      sid: `TR_${userId}_${source}`,
      mediaStreamTrack: {},
      attachedElements: [] as FakeAudioEl[],
      attach: () => {
        track.attachedElements.push(el);
        return el;
      },
      detach: () => track.attachedElements.splice(0),
    };
    FakeRoom.last!.emit("TrackSubscribed", track, { source }, { identity: userId });
    return { el, track };
  }

  beforeEach(() => {
    memoryStorage.clear();
    createdAudio.length = 0;
    gains.length = 0;
    useVoiceStore.setState({ volumes: {} });
  });

  it("turns one person down without touching the others and remembers it", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const loud = subscribe("loud");
    const other = subscribe("other");
    useVoiceStore.getState().setPeerVolume("loud", 0.4);
    expect(loud.el.volume).toBe(0.4);
    expect(loud.el.muted).toBe(false);
    expect(other.el.volume).toBe(1);
    expect(createdAudio).toHaveLength(0);
    expect(JSON.parse(memoryStorage.get("quazar_peer_volumes")!)).toEqual({ loud: 0.4 });
  });

  it("boosts a quiet person through WebAudio and mutes the plain element", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const quiet = subscribe("quiet");
    useVoiceStore.getState().setPeerVolume("quiet", 1.8);
    expect(quiet.el.muted).toBe(true);
    expect(createdAudio).toHaveLength(1);
    expect(gains[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(0.9, 0, expect.any(Number));

    // Обратно к 100 % — усилитель убираем, звук снова идёт напрямую.
    useVoiceStore.getState().setPeerVolume("quiet", 1);
    expect(createdAudio[0].removed).toBe(true);
    expect(quiet.el.muted).toBe(false);
    expect(quiet.el.volume).toBe(1);
    expect(memoryStorage.has("quazar_peer_volumes")).toBe(false);
  });

  it("applies the saved volume as soon as the person is heard", async () => {
    useVoiceStore.getState().setPeerVolume("quiet", 2.5);
    expect(useVoiceStore.getState().volumes.quiet).toBe(2);
    await useVoiceStore.getState().join("s1", "p1");
    const quiet = subscribe("quiet");
    await vi.waitFor(() => expect(quiet.el.muted).toBe(true));
    expect(gains[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 0, expect.any(Number));

    await useVoiceStore.getState().leave();
    expect(createdAudio[0].removed).toBe(true);
  });

  it("controls screen sound separately from the presenter's microphone", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const microphone = subscribe("presenter");
    const screen = subscribe("presenter", "screen_share_audio");
    useScreenAudio.getState().setVolume(0.35);
    expect(screen.el.volume).toBe(0.35);
    expect(microphone.el.volume).toBe(1);
    useVoiceStore.getState().setPeerVolume("presenter", 0.7);
    expect(microphone.el.volume).toBe(0.7);
    expect(screen.el.volume).toBe(0.35);
    useScreenAudio.getState().setEnabled(false);
    expect(screen.el.volume).toBe(0);
    expect(microphone.el.volume).toBe(0.7);
    useScreenAudio.getState().setEnabled(true);
    expect(screen.el.volume).toBe(0.35);
    expect(microphone.el.volume).toBe(0.7);
  });

  it("applies screen preferences to a newly subscribed stream and preserves mute after deafen", async () => {
    useScreenAudio.getState().setVolume(0.25);
    useScreenAudio.getState().setEnabled(false);
    await useVoiceStore.getState().join("s1", "p1");
    const screen = subscribe("presenter", "screen_share_audio");
    const microphone = subscribe("presenter");
    expect(screen.el.volume).toBe(0);
    await useVoiceStore.getState().toggleDeafen();
    expect(microphone.el.volume).toBe(0);
    await useVoiceStore.getState().toggleDeafen();
    expect(microphone.el.volume).toBe(1);
    expect(screen.el.volume).toBe(0);
    useScreenAudio.getState().setEnabled(true);
    expect(screen.el.volume).toBe(0.25);
  });
});

describe("silencing a person cannot be bypassed", () => {
  function subscribe(userId: string, sid = `TR_${userId}`) {
    const el = new FakeAudioEl();
    const extra = new FakeAudioEl();
    const track = {
      kind: "audio",
      sid,
      mediaStreamTrack: {},
      // LiveKit может держать у дорожки и другие элементы, кроме выданного нам.
      attachedElements: [] as FakeAudioEl[],
      attach: () => {
        track.attachedElements.push(el, extra);
        return el;
      },
      detach: () => track.attachedElements.splice(0),
    };
    FakeRoom.last!.emit("TrackSubscribed", track, { source: "microphone" }, { identity: userId });
    return { el, extra, track };
  }

  beforeEach(() => {
    memoryStorage.clear();
    createdAudio.length = 0;
    gains.length = 0;
    useVoiceStore.setState({ volumes: {} });
  });

  it("puts the mute back when the library unmutes an element (iPhone on return to the app)", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const peer = subscribe("pelmen");
    useVoiceStore.getState().setPeerVolume("pelmen", 0);
    expect(peer.el.muted).toBe(true);
    // Room.startAudio: e.muted = false; e.play()
    peer.el.muted = false;
    peer.el.dispatchEvent(new Event("volumechange"));
    expect(peer.el.muted).toBe(true);

    useVoiceStore.getState().setPeerVolume("pelmen", 1);
    await useVoiceStore.getState().toggleDeafen();
    peer.el.muted = false;
    peer.el.dispatchEvent(new Event("play"));
    expect(peer.el.muted).toBe(true);
    await useVoiceStore.getState().toggleDeafen();
    expect(peer.el.muted).toBe(false);
  });

  it("silences every element the library keeps for the track", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const peer = subscribe("pelmen");
    await useVoiceStore.getState().toggleDeafen();
    expect(peer.el.muted).toBe(true);
    expect(peer.extra.muted).toBe(true);
    expect(peer.extra.volume).toBe(0);
    await useVoiceStore.getState().toggleDeafen();
  });

  it("does not leave a boosted person playing on their own when the track arrives again", async () => {
    useVoiceStore.getState().setPeerVolume("pelmen", 1.5);
    await useVoiceStore.getState().join("s1", "p1");
    const first = subscribe("pelmen");
    await vi.waitFor(() => expect(createdAudio).toHaveLength(1));
    const firstBoost = createdAudio[0];
    // Та же дорожка пришла ещё раз, без отписки.
    const second = subscribe("pelmen");
    await vi.waitFor(() => expect(createdAudio).toHaveLength(2));
    expect(firstBoost.removed).toBe(true);
    expect(first.el.removed).toBe(true);
    expect(first.el.muted).toBe(true);

    // И громкость 0, и «Выключить звук» доходят до той дорожки, что играет сейчас.
    useVoiceStore.getState().setPeerVolume("pelmen", 0);
    expect(createdAudio[1].removed).toBe(true);
    expect(second.el.muted).toBe(true);
    useVoiceStore.getState().setPeerVolume("pelmen", 1);
    await useVoiceStore.getState().toggleDeafen();
    expect(second.el.muted).toBe(true);
    await useVoiceStore.getState().toggleDeafen();
  });

  it("forgets the elements of a track the library already detached by itself", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const peer = subscribe("pelmen");
    peer.track.attachedElements.splice(0); // LiveKit отсоединил сам, detach() теперь пуст
    FakeRoom.last!.emit("TrackUnsubscribed", peer.track);
    expect(peer.el.removed).toBe(true);
    expect(peer.el.muted).toBe(true);
  });
});

describe("micErrorText", () => {
  it("explains each kind of failure", async () => {
    const { micErrorText } = await import("../voice");
    expect(micErrorText(new DOMException("x", "NotAllowedError"))).toMatch(/Разрешите/);
    expect(micErrorText(new DOMException("x", "NotFoundError"))).toMatch(/не найден/);
    expect(micErrorText(new DOMException("x", "NotReadableError"))).toMatch(/занят/);
    expect(micErrorText(new Error("publish timed out"))).toMatch(/publish timed out/);
  });
});

describe("microphone unplugged and plugged back", () => {
  it("keeps the planet, says so, and brings the microphone back by itself", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const room = FakeRoom.last!;
    const pub = room.published[0];
    await pub.mute(); // человек был с выключенным микрофоном — так и останется
    const unplugged = mic;
    const denoiser = FakeDenoiser.last!;

    // Других микрофонов нет.
    micMissing = true;
    devices = [];
    unplugged.unplug();
    await vi.waitFor(() => expect(useVoiceStore.getState().notice).toBe("Микрофон отключён — подключите его снова, звук включится сам"));
    // Тишина из-за выдернутого микрофона — не «шумоподавление не заработало».
    denoiser.onFailed!("silent");
    expect(useVoiceStore.getState().notice).toMatch(/Микрофон отключён/);
    expect(useVoiceStore.getState().status).toBe("connected");

    // Вставили обратно.
    micMissing = false;
    mic = new FakeTrack("mic");
    devices = [{ kind: "audioinput", deviceId: "mic", groupId: "g-mic", label: "Микрофон" }];
    await useVoiceStore.getState().recoverMicrophone();
    expect(FakeDenoiser.last).not.toBe(denoiser);
    expect(pub.audioTrack.replaceTrack).toHaveBeenLastCalledWith(FakeDenoiser.last!.track, true);
    expect(unplugged.stopped).toBe(true);
    expect(pub.isMuted).toBe(true);
    expect(room.published).toHaveLength(1);
    expect(useVoiceStore.getState().notice).toBe("Микрофон снова работает");
  });

  it("moves to another microphone at once when the headset is pulled out", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const pub = FakeRoom.last!.published[0];
    const headset = mic;
    mic = new FakeTrack("built-in");
    devices = [{ kind: "audioinput", deviceId: "built-in", groupId: "g-built-in", label: "Встроенный" }];
    headset.unplug();
    await vi.waitFor(() => expect(pub.audioTrack.replaceTrack).toHaveBeenLastCalledWith(FakeDenoiser.last!.track, true));
    expect(headset.stopped).toBe(true);
    expect(useVoiceStore.getState().notice).toBeNull();
  });

  it("leaves a working microphone alone when nothing relevant changed", async () => {
    await useVoiceStore.getState().join("s1", "p1");
    const before = micRequests;
    await useVoiceStore.getState().recoverMicrophone();
    expect(micRequests).toBe(before);
  });

  it("picks up a microphone that was missing when entering the planet", async () => {
    micMissing = true;
    await useVoiceStore.getState().join("s1", "p1");
    expect(useVoiceStore.getState().micUnavailable).toBe(true);
    micMissing = false;
    await useVoiceStore.getState().recoverMicrophone();
    expect(useVoiceStore.getState().micUnavailable).toBe(false);
    expect(FakeRoom.last!.published).toHaveLength(1);
  });
});

describe("room connection sounds", () => {
  it("beeps only when the room stays lost for a while and greets the return", async () => {
    vi.useFakeTimers();
    try {
      useVoiceStore.setState({ status: "connected" });
      sounds.play.mockClear();
      // Короткий обрыв: LiveKit вернул связь быстрее двух секунд — тишина.
      useVoiceStore.setState({ status: "reconnecting" });
      vi.advanceTimersByTime(1500);
      useVoiceStore.setState({ status: "connected" });
      vi.advanceTimersByTime(2000);
      expect(sounds.startLost).not.toHaveBeenCalled();
      expect(sounds.play).not.toHaveBeenCalled();

      useVoiceStore.setState({ status: "reconnecting" });
      vi.advanceTimersByTime(2000);
      expect(sounds.startLost).toHaveBeenCalledOnce();
      useVoiceStore.setState({ status: "connected" });
      expect(sounds.stopLost).toHaveBeenCalledOnce();
      expect(sounds.play).toHaveBeenCalledWith("enter");
    } finally {
      useVoiceStore.setState({ status: "idle" });
      vi.useRealTimers();
    }
  });
});
