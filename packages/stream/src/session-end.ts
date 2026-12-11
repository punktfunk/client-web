// When a lost stream is dialed again: core's `punktfunk_core::client::Redial`, which
// `session-end-vectors.json` pins for every client.

/** The wait before each redial of one budget, in ms. */
const SCHEDULE_MS: readonly number[] = [0, 1000, 2000, 4000, 8000];
/** A redialed stream up this long fills its budget again. */
const REFILL_AFTER_MS = 60_000;

/** The redial budget of one stream. A stream the player starts again gets a new one. */
export class Redial {
  /** Waits handed out since the budget was last full. */
  private asked = 0;
  /** When the redialed stream came up, in ms; `null` while none is up. */
  private upSince: number | null = null;

  /** The wait in ms before the next dial, or `null` once the budget is spent and the stream
   *  ends as lost. Ask once per lost link and once per redial that did not connect. */
  next(now: number): number | null {
    if (this.upSince !== null && now - this.upSince >= REFILL_AFTER_MS) this.asked = 0;
    this.upSince = null;
    const wait = SCHEDULE_MS[this.asked];
    if (wait === undefined) return null;
    this.asked++;
    return wait;
  }

  /** The stream is up as of `now`. A second call keeps the first time. */
  streamed(now: number): void {
    this.upSince ??= now;
  }
}
