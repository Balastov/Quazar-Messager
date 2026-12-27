/** Держит плеер на общей позиции и отличает нажатие человека в плеере от того, что плеер делает сам
 * (реклама, подзагрузка, запрет автозапуска). Время — часы страницы, мс. */
import type { Command, News, PlayState } from "./players";

/** Что сейчас смотрят все: position была верна в момент at. version растёт с каждым общим действием. */
export interface Target { version: number; playing: boolean; position: number; at: number }
export type UserAction = { action: "play" | "pause" | "seek"; position: number };
export interface Status {
  ready: boolean; title: string | null; duration: number | null;
  /** Должно играть, но браузер ждёт нажатия на само видео. */
  tap: boolean;
  /** Плеер так и не отозвался: сайт недоступен. */
  silent: boolean;
  error: string | null;
}

/** Меньшую разницу не трогаем: каждая перемотка у чужого плеера — это подзагрузка. */
const DRIFT_S = 2;
const PAUSED_DRIFT_S = 0.7;
const SEEK_EVERY_MS = 4000;
const RETRY_MS = 2500;
/** Столько после нашей команды перемены в плеере считаем ответом на неё. */
const ECHO_MS = 1500;
const JUMP_S = 2.5;
/** Перетаскивание ползунка начинается с паузы: ждём, не окажется ли она перемоткой. */
const PAUSE_SETTLE_MS = 500;
/** Сколько ждём, что общее состояние подтвердит нажатие. */
const HOLD_MS = 4000;
const TAP_MS = 5000;
const SILENT_MS = 15000;

export class Sync {
  private target: Target | null = null;
  private held: (Target & { until: number }) | null = null;
  private can = false;
  private state: PlayState | null = null;
  private stateAt = 0;
  private started = false;
  private time = 0;
  private timeAt: number | null = null;
  private ad = false;
  private live = false;
  private commandAt = -Infinity;
  private seekAt = -Infinity;
  private waitingSince: number | null = null;
  private pauseAt: number | null = null;
  private ended = false;
  private born: number;
  private status: Status = { ready: false, title: null, duration: null, tap: false, silent: false, error: null };

  constructor(private act: {
    now: () => number;
    send: (command: Command) => void;
    /** Человек сейчас работает с самим плеером, а не с остальной страницей. */
    engaged: () => boolean;
    user: (action: UserAction) => void;
    ended: () => void;
    status: (status: Status) => void;
  }) { this.born = act.now(); }

  aim(target: Target, can: boolean) {
    this.can = can;
    if (this.target?.version !== target.version) { this.held = null; this.ended = false; }
    this.target = target;
    this.tick();
  }

  /** Общая позиция сейчас. */
  private wanted(): { playing: boolean; position: number } | null {
    const now = this.act.now();
    if (this.held && now > this.held.until) this.held = null;
    const target = this.held ?? this.target;
    if (!target) return null;
    const position = target.position + (target.playing ? Math.max(0, now - target.at) / 1000 : 0);
    return { playing: target.playing, position: this.status.duration ? Math.min(position, this.status.duration) : position };
  }

  /** Где плеер сейчас: время он сообщает не каждую секунду. */
  private position(): number {
    return this.time + (this.state === "playing" && this.timeAt !== null ? (this.act.now() - this.timeAt) / 1000 : 0);
  }

  private command(command: Command) { this.commandAt = this.act.now(); this.act.send(command); }

  private report(change: Partial<Status>) {
    const next = { ...this.status, ...change };
    if ((Object.keys(next) as (keyof Status)[]).every((key) => next[key] === this.status[key])) return;
    this.status = next;
    this.act.status(next);
  }

  /** Нажатие человека в плеере действует на всех; до ответа сервера не спорим с ним. */
  private userDid(action: UserAction["action"], position: number) {
    const now = this.act.now();
    const playing = action === "seek" ? this.wanted()?.playing ?? false : action === "play";
    this.held = { version: this.target?.version ?? 0, playing, position, at: now, until: now + HOLD_MS };
    this.act.user({ action, position: Math.max(0, position) });
  }

  private byHand(): boolean {
    return this.can && !this.ad && this.started && this.act.now() - this.commandAt > ECHO_MS && this.act.engaged();
  }

  hear(news: News) {
    const now = this.act.now();
    if (news.live) this.live = true;
    if (news.ad !== undefined) { this.ad = news.ad; this.timeAt = news.ad ? null : now; if (news.ad) this.pauseAt = null; }
    const known: Partial<Status> = {};
    if (news.ready && !this.status.ready) Object.assign(known, { ready: true, silent: false });
    if (news.error) known.error = news.error;
    if (news.title) known.title = news.title;
    if (news.duration && news.duration <= 86400 && !this.live && (!this.status.duration || Math.abs(news.duration - this.status.duration) > 1)) known.duration = news.duration;
    this.report(known);
    if (news.time !== undefined) this.moved(news.time);
    if (news.state && news.state !== this.state) this.turned(news.state);
    if (known.ready) this.tick();
  }

  private moved(time: number) {
    const now = this.act.now();
    const jumped = this.timeAt !== null && (time - this.position() > JUMP_S || time < this.time - JUMP_S);
    // Время пошло, а о конце подзагрузки плеер промолчал.
    const runs = this.state === "buffering" && this.started && time > this.time && time - this.time < JUMP_S;
    // Ролик пошёл — значит, реклама кончилась, даже если плеер об этом не сказал.
    if (this.ad && this.timeAt === null && time > this.time && time - this.time < JUMP_S) this.ad = false;
    this.time = time;
    this.timeAt = this.ad ? null : now;
    if (runs) this.turned("playing");
    const wanted = this.wanted();
    // Прыгнули туда, где и так вся комната, — это догнала наша собственная перемотка.
    if (jumped && !this.live && wanted && Math.abs(time - wanted.position) > JUMP_S && this.byHand()) { this.pauseAt = null; this.userDid("seek", time); }
  }

  private turned(state: PlayState) {
    const now = this.act.now(), before = this.state, steady = now - this.stateAt;
    // До смены состояния время шло само — запоминаем, где остановились.
    if (this.timeAt !== null) { this.time = this.position(); this.timeAt = now; }
    this.state = state;
    this.stateAt = now;
    this.pauseAt = null;
    const wanted = this.wanted();
    if (state === "playing") {
      const first = !this.started;
      this.started = true;
      this.waitingSince = null;
      this.report({ tap: false, error: null });
      if (first) this.commandAt = this.commandAt === -Infinity ? -Infinity : now;
      if (wanted && !wanted.playing && !this.ad && this.can && now - this.commandAt > ECHO_MS && this.act.engaged()) this.userDid("play", this.position());
    } else if (state === "paused") {
      if (before === "playing" && steady > ECHO_MS && wanted?.playing && this.byHand()) this.pauseAt = now;
    } else if (state === "ended" && !this.ended && !this.ad) {
      this.ended = true;
      this.act.ended();
    }
  }

  /** Раз в полсекунды. */
  tick() {
    const now = this.act.now();
    if (!this.status.ready) {
      if (now - this.born > SILENT_MS) this.report({ silent: true });
      return;
    }
    if (this.pauseAt !== null) {
      if (now - this.pauseAt < PAUSE_SETTLE_MS) return;
      this.pauseAt = null;
      if (this.byHand()) this.userDid("pause", this.time);
    }
    const wanted = this.wanted();
    if (!wanted || this.ad || this.status.error) return;
    const running = this.state === "playing" || this.state === "buffering";
    const atEnd = this.state === "ended" && (this.live || !this.status.duration || wanted.position >= this.status.duration - DRIFT_S);
    if (wanted.playing && !running && !atEnd) {
      this.waitingSince ??= now;
      if (now - this.waitingSince > TAP_MS) this.report({ tap: true });
      if (now - this.commandAt > RETRY_MS) this.command({ do: "play" });
      return;
    }
    if (!wanted.playing) {
      this.waitingSince = null;
      this.report({ tap: false });
      if (running && now - this.commandAt > (this.state === "playing" ? ECHO_MS : RETRY_MS)) { this.command({ do: "pause" }); return; }
    }
    // Не начинавший плеер от перемотки заиграл бы сам, а в эфире позиция у каждого своя.
    if (!this.started || this.live || atEnd || this.timeAt === null) return;
    const drift = Math.abs(wanted.position - this.position());
    if (this.state === "buffering" && wanted.playing) return;
    if (wanted.playing ? drift > DRIFT_S && now - this.seekAt > SEEK_EVERY_MS : drift > PAUSED_DRIFT_S && now - this.seekAt > RETRY_MS) {
      this.seekAt = now;
      this.time = wanted.position;
      this.timeAt = now;
      this.command({ do: "seek", time: wanted.position });
    }
  }
}
