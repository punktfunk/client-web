// The pads as the console reads them: every standard-mapping pad the browser lists, merged into one
// sample a frame, so any of them can drive it.

/** A standard-mapping pad's buttons, in the order `pf_console_pad` reads its bits: A, B, X, Y,
 *  L1, R1, then the D-pad's up, down, left, right, then ⧉ (View, Create, −). */
const PAD_BITS = [0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 8];

/** L2 and R2. A browser gives their travel as `value`, 0 or 1 where the trigger is only a button. */
const TRIGGERS = [6, 7] as const;

/** What `Engine.console.pad` takes, and which pads it came from. */
export interface PadSample {
  buttons: number;
  /** −32767 to 32767, +y down. */
  lx: number;
  ly: number;
  /** 0 to 32767. */
  lt: number;
  rt: number;
  /** The `Gamepad.id` of every pad read. */
  ids: string[];
  /** The `Gamepad.id` of a pad with a button down or a trigger past half way. */
  pressed: string | null;
  /** The `Gamepad.index` of a pad that pressed, or pushed its stick past half way. */
  acted: number | null;
}

/** The stick and each trigger are the pad's that moved its own the furthest. */
export function padSample(pads: Iterable<Gamepad | null>): PadSample {
  const s: PadSample = { buttons: 0, lx: 0, ly: 0, lt: 0, rt: 0, ids: [], pressed: null, acted: null };
  for (const g of pads) {
    if (!g || g.mapping !== "standard") continue;
    s.ids.push(g.id);
    let own = 0;
    PAD_BITS.forEach((b, bit) => {
      if (g.buttons[b]?.pressed) own |= 1 << bit;
    });
    s.buttons |= own;
    const [lt, rt] = TRIGGERS.map((b) => g.buttons[b]?.value ?? 0) as [number, number];
    s.lt = Math.max(s.lt, Math.round(lt * 32767));
    s.rt = Math.max(s.rt, Math.round(rt * 32767));
    const pressed = own !== 0 || Math.max(lt, rt) > 0.5;
    if (pressed) s.pressed = g.id;
    const x = g.axes[0] ?? 0;
    const y = g.axes[1] ?? 0;
    if (Math.hypot(x, y) > Math.hypot(s.lx, s.ly) / 32767) {
      s.lx = Math.round(x * 32767);
      s.ly = Math.round(y * 32767);
    }
    if (pressed || Math.hypot(x, y) > 0.5) s.acted = g.index;
  }
  return s;
}
