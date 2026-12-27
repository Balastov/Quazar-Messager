/** Сколько надо говорить, чтобы рука опустилась. */
export const LONG_TALK_MS = 5000;
/** Паузы между фразами короче этой речь не прерывают. */
export const TALK_GAP_MS = 1500;

/** Замечает долгую речь: зовёт onLong, когда человек говорит LONG_TALK_MS с короткими паузами. */
export class LongTalk {
  private since: number | null = null;
  private speaking = false;
  private long: ReturnType<typeof setTimeout> | undefined;
  private gap: ReturnType<typeof setTimeout> | undefined;

  constructor(private onLong: () => void) {}

  update(speaking: boolean): void {
    if (speaking === this.speaking) return;
    this.speaking = speaking;
    clearTimeout(this.long);
    clearTimeout(this.gap);
    if (!speaking) {
      this.gap = setTimeout(() => { this.since = null; }, TALK_GAP_MS);
      return;
    }
    this.since ??= Date.now();
    this.long = setTimeout(() => { this.since = null; this.onLong(); }, Math.max(0, this.since + LONG_TALK_MS - Date.now()));
  }

  /** Забыть, сколько уже говорили. */
  reset(): void {
    clearTimeout(this.long);
    clearTimeout(this.gap);
    this.since = null;
    this.speaking = false;
  }
}
