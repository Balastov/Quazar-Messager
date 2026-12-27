import { beforeEach, describe, expect, it } from "vitest";
import { EMBEDS, readMessage, type Command } from "../players";
import { readWatchHash, watchUrl } from "../protocol";
import { Sync, type Status, type UserAction } from "../sync";

const RUTUBE = "0123456789abcdef0123456789abcdef";

describe("плееры сайтов", () => {
  it("открывает ролик только по правильному id", () => {
    expect(EMBEDS.youtube.src("dQw4w9WgXcQ", "https://quazar-msg.ru")).toContain("/embed/dQw4w9WgXcQ?enablejsapi=1");
    expect(EMBEDS.rutube.src(`${RUTUBE}:key`, "")).toBe(`https://rutube.ru/play/embed/${RUTUBE}/?p=key`);
    expect(EMBEDS.vk.src("-1_2:abc", "")).toBe("https://vkvideo.ru/video_ext.php?oid=-1&id=2&hash=abc&js_api=1");
    expect(EMBEDS.vimeo.src("76979871:8272103f6e", "")).toContain("/video/76979871?playsinline=1&h=8272103f6e");
    for (const embed of Object.values(EMBEDS)) expect(embed.src("../evil?x=1", "")).toBeNull();
  });

  it("понимает ответы каждого сайта", () => {
    expect(readMessage(EMBEDS.youtube, JSON.stringify({ event: "infoDelivery", info: { currentTime: 5, duration: 60, playerState: 2, videoData: { title: "Кино" } } })))
      .toEqual({ ready: true, time: 5, duration: 60, state: "paused", title: "Кино" });
    expect(readMessage(EMBEDS.youtube, JSON.stringify({ event: "onError", info: 150 }))?.error).toContain("только на самом сайте");
    expect(readMessage(EMBEDS.rutube, JSON.stringify({ type: "player:changeState", data: { state: "playing" } }))).toEqual({ ready: true, ad: false, state: "playing" });
    expect(readMessage(EMBEDS.rutube, JSON.stringify({ type: "player:currentTime", data: { time: 7, duration: 90 } }))).toEqual({ ready: true, time: 7, duration: 90 });
    // Так Rutube отвечает на самом деле: реклама — отдельное состояние, после перемотки только seeked.
    const rutube = (state: string, isPlaying: boolean) => readMessage(EMBEDS.rutube, JSON.stringify({ type: "player:changeState", data: { state, isPlaying } }));
    expect(rutube("advert", true)).toEqual({ ready: true, ad: true });
    expect(rutube("playing", true)).toEqual({ ready: true, ad: false, state: "playing" });
    expect(rutube("seeked", true)).toEqual({ ready: true, state: "playing" });
    expect(rutube("pause", false)).toEqual({ ready: true, state: "paused" });
    expect(readMessage(EMBEDS.vk, { event: "timeupdate", time: 3, duration: 30, state: "playing" })).toEqual({ ready: true, time: 3, duration: 30, state: "playing" });
    expect(readMessage(EMBEDS.vimeo, { event: "pause", data: { seconds: 4, duration: 10 } })).toEqual({ time: 4, duration: 10, state: "paused" });
    expect(readMessage(EMBEDS.vk, "не json")).toBeNull();
  });

  it("адрес страницы плеера возвращает тот же ролик", () => {
    const file = "https://cdn.example.com/a b.mp4?x=1#y";
    expect(readWatchHash(new URL(watchUrl("https://quazar-msg.ru", "file", file)).hash)).toEqual({ provider: "file", ref: file });
    expect(readWatchHash("#evil/1")).toBeNull();
  });
});

describe("общая позиция", () => {
  let now: number, engaged: boolean, sent: Command[], users: UserAction[], ends: number, status: Status | null, sync: Sync;
  const pass = (ms: number) => { for (let left = ms; left > 0; left -= 500) { now += 500; sync.tick(); } };
  /** Плеер играет сам: сообщает время каждые полсекунды. */
  const play = (from: number, ms: number) => { for (let at = 0; at < ms; at += 500) { now += 500; sync.hear({ time: from + (at + 500) / 1000 }); sync.tick(); } return from + ms / 1000; };
  const aim = (version: number, playing: boolean, position: number, can = true) => sync.aim({ version, playing, position, at: now }, can);

  beforeEach(() => {
    now = 1_000_000; engaged = false; sent = []; users = []; ends = 0; status = null;
    sync = new Sync({ now: () => now, send: (c) => sent.push(c), engaged: () => engaged, user: (a) => users.push(a), ended: () => { ends++; }, status: (s) => { status = s; } });
  });

  it("запускает ролик и догоняет комнату", () => {
    aim(1, true, 100);
    sync.hear({ ready: true, duration: 600 });
    expect(sent).toEqual([{ do: "play" }]);
    now += 300; sync.hear({ state: "playing", time: 0 });
    pass(500);
    expect(sent[1]).toMatchObject({ do: "seek" });
    expect((sent[1] as { time: number }).time).toBeCloseTo(100.8, 1);
    sync.hear({ time: 101 });
    play(101, 10_000);
    expect(sent).toHaveLength(2);
    expect(users).toEqual([]);
  });

  it("пауза и перемотка в самом плеере действуют на всех, а реклама и подзагрузка — нет", () => {
    aim(1, true, 0);
    sync.hear({ ready: true, duration: 600 });
    sync.hear({ state: "playing", time: 0 });
    let at = play(0, 5000);
    // Не нажимал — плеер встал сам: просим играть дальше, комнату не трогаем.
    sync.hear({ state: "paused" }); pass(3000);
    expect(users).toEqual([]);
    expect(sent[sent.length - 1]).toEqual({ do: "play" });
    sync.hear({ state: "playing", time: at + 3 }); at = play(at + 3, 5000);
    engaged = true;
    sync.hear({ ad: true }); sync.hear({ state: "paused" }); pass(2000); sync.hear({ state: "playing" }); sync.hear({ ad: false });
    expect(users).toEqual([]);
    play(at, 3000);
    sync.hear({ state: "paused" }); pass(1000);
    expect(users).toEqual([{ action: "pause", position: expect.closeTo(at + 3, 0) }]);
    // Пока сервер не ответил, с человеком не спорим.
    const before = sent.length; pass(2000);
    expect(sent).toHaveLength(before);
    aim(2, false, at + 3); pass(3000);
    sync.hear({ state: "playing" });
    expect(users[users.length - 1]).toMatchObject({ action: "play" });
    aim(3, true, at + 3); now += 0;
    at = play(at + 3, 4000);
    // Перетащил ползунок: пауза на миг, подзагрузка, новое место.
    sync.hear({ state: "paused" }); now += 200; sync.hear({ state: "buffering" }); sync.hear({ time: 300 }); sync.hear({ state: "playing" });
    expect(users[users.length - 1]).toEqual({ action: "seek", position: 300 });
    expect(users).toHaveLength(3);
  });

  it("без права управлять плеер возвращается к комнате", () => {
    aim(1, true, 0, false);
    sync.hear({ ready: true }); sync.hear({ state: "playing", time: 0 });
    play(0, 5000);
    engaged = true;
    sync.hear({ state: "paused" }); pass(3000);
    expect(users).toEqual([]);
    expect(sent[sent.length - 1]).toEqual({ do: "play" });
  });

  it("чужая пауза останавливает и ставит туда же", () => {
    aim(1, true, 0);
    sync.hear({ ready: true }); sync.hear({ state: "playing", time: 0 });
    play(0, 5000);
    aim(2, false, 20);
    expect(sent[sent.length - 1]).toEqual({ do: "pause" });
    sync.hear({ state: "paused", time: 5.1 }); pass(500);
    expect(sent[sent.length - 1]).toEqual({ do: "seek", time: 20 });
  });

  it("говорит, когда нужен палец, сайт молчит и ролик кончился", () => {
    pass(16_000);
    expect(status?.silent).toBe(true);
    aim(1, true, 0);
    sync.hear({ ready: true });
    expect(status).toMatchObject({ ready: true, silent: false });
    pass(6000);
    expect(status?.tap).toBe(true);
    sync.hear({ state: "playing", time: 0 });
    expect(status?.tap).toBe(false);
    play(0, 2000);
    sync.hear({ state: "ended" }); sync.hear({ state: "ended" });
    expect(ends).toBe(1);
    const before = sent.length; pass(5000);
    expect(sent).toHaveLength(before);
  });

  it("прямой эфир не перематывает", () => {
    aim(1, true, 10);
    sync.hear({ ready: true, live: true, duration: 5000 }); sync.hear({ state: "playing", time: 4000 });
    play(4000, 10_000);
    expect(sent.filter((c) => c.do === "seek")).toEqual([]);
    expect(status?.duration).toBeNull();
  });
});
