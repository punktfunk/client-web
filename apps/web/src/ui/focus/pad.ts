// A controller as a keyboard: the D-pad and the left stick are the arrows, the south button is
// Enter, the east button is Escape. `PadKeys` turns samples into presses and knows no browser;
// `watchPads` samples the browser's pads once a frame.

export type PadKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter" | "Escape";

/** One press or release, as `keydown` and `keyup` have them. */
export interface PadPress {
  key: PadKey;
  down: boolean;
  repeat: boolean;
}

/** The part of a `Gamepad` this reads, in the Standard Gamepad's order. */
export interface PadSample {
  readonly buttons: ReadonlyArray<{ readonly pressed: boolean }>;
  readonly axes: readonly number[];
}

/** How long a direction is held before it repeats, then the time between repeats. */
export const REPEAT_AFTER_MS = 400;
export const REPEAT_EVERY_MS = 100;

/** The travel that turns the stick into a direction. A stick already pushed keeps its direction
 *  down to the lower one, so a thumb resting near the edge does not press twice. */
const STICK_ON = 0.5;
const STICK_OFF = 0.4;

/** Standard Gamepad button indices. */
const BUTTONS: ReadonlyArray<readonly [index: number, key: PadKey]> = [
  [0, "Enter"],
  [1, "Escape"],
  [12, "ArrowUp"],
  [13, "ArrowDown"],
  [14, "ArrowLeft"],
  [15, "ArrowRight"],
];

/** The other buttons a shortcut can hold: all but the triggers. */
const PARTNERS = [2, 3, 4, 5, 8, 9, 10, 11, 16];

const isArrow = (key: PadKey): boolean => key.startsWith("Arrow");

export class PadKeys {
  private readonly down = new Set<PadKey>();
  /** Held since before this began to listen, or pressed as part of a shortcut: silent until
   *  released. */
  private stale = new Set<PadKey>();
  private parked = false;
  /** Each pad's stick direction, by its place in the sample. */
  private readonly sticks: Array<PadKey | undefined> = [];
  /** When the held direction presses again. */
  private due = 0;

  /** Someone else reads the pads from here. What is held when `step` runs next belongs to them:
   *  the press that ends a stream must not press a button on the page after it. */
  park(): void {
    this.down.clear();
    this.parked = true;
  }

  /** The presses since the last call. Every pad counts, and one direction at a time. */
  step(now: number, pads: readonly PadSample[]): PadPress[] {
    const held = new Set<PadKey>();
    pads.forEach((pad, i) => {
      // Select + A is a shortcut, not a press of A on whatever has focus.
      const chord = PARTNERS.some((b) => pad.buttons[b]?.pressed);
      for (const [index, key] of BUTTONS) {
        if (!pad.buttons[index]?.pressed) continue;
        held.add(key);
        if (chord && !this.down.has(key)) this.stale.add(key);
      }
      const stick = stickKey(pad.axes, this.sticks[i]);
      this.sticks[i] = stick;
      if (stick) held.add(stick);
    });
    if (this.parked) this.stale = new Set(held);
    this.parked = false;
    for (const key of this.stale) if (!held.has(key)) this.stale.delete(key);

    const live = [...held].filter((key) => !this.stale.has(key));
    // The direction already down stays the one while it is held; a second one waits.
    const arrow = live.find((key) => isArrow(key) && this.down.has(key)) ?? live.find(isArrow);
    const wanted = live.filter((key) => !isArrow(key) || key === arrow);

    const out: PadPress[] = [];
    for (const key of this.down) {
      if (wanted.includes(key)) continue;
      this.down.delete(key);
      out.push({ key, down: false, repeat: false });
    }
    for (const key of wanted) {
      const repeat = this.down.has(key);
      if (repeat && (!isArrow(key) || now < this.due)) continue;
      this.down.add(key);
      if (isArrow(key)) this.due = now + (repeat ? REPEAT_EVERY_MS : REPEAT_AFTER_MS);
      out.push({ key, down: true, repeat });
    }
    return out;
  }
}

/** The left stick as one direction: the one it had while that still holds, else its longer axis. */
function stickKey(axes: readonly number[], was: PadKey | undefined): PadKey | undefined {
  const x = axes[0] ?? 0;
  const y = axes[1] ?? 0;
  const travel: Partial<Record<PadKey, number>> = { ArrowRight: x, ArrowLeft: -x, ArrowDown: y, ArrowUp: -y };
  if (was && (travel[was] ?? 0) > STICK_OFF) return was;
  if (Math.max(Math.abs(x), Math.abs(y)) <= STICK_ON) return undefined;
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? "ArrowRight" : "ArrowLeft";
  return y > 0 ? "ArrowDown" : "ArrowUp";
}

/** Hand every pad press to `press` while `ours` says the pads are the page's. Samples once a
 *  frame, never on a hidden page, and not at all with no pad connected. Returns the stop. */
export function watchPads(ours: () => boolean, press: (p: PadPress) => void): () => void {
  const keys = new PadKeys();
  let frame = 0;
  const tick = (now: number) => {
    frame = 0;
    if (!ours()) {
      keys.park();
    } else {
      // The standard mapping only, as the stream forwards: any other puts its buttons elsewhere.
      const pads = navigator.getGamepads().filter((g) => g?.mapping === "standard") as Gamepad[];
      for (const p of keys.step(now, pads)) press(p);
      if (pads.length === 0) return;
    }
    frame = requestAnimationFrame(tick);
  };
  const start = () => {
    if (!frame && typeof navigator.getGamepads === "function") frame = requestAnimationFrame(tick);
  };
  window.addEventListener("gamepadconnected", start);
  start();
  return () => {
    window.removeEventListener("gamepadconnected", start);
    cancelAnimationFrame(frame);
  };
}
