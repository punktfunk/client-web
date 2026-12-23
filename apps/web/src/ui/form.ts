// Which form the web shell draws in, decided here and nowhere else. The desk form is for a mouse
// at arm's length. The TV form is for anything steered by a remote or a controller, read from
// across a room and drawn by a weak GPU: a packaged TV app, or a TV's or console's browser.
//
// The fields are separate because they are separate facts. CSS and components key on the
// field they mean (`data-paint`, `useForm().steer`), never on `name`, so one field can change
// alone.

import { MotionGlobalConfig } from "motion/react";
import { createContext, useContext } from "react";

export interface Form {
  /** `tv`: steered by a remote or controller, read from across a room, on a weak GPU. */
  name: "desk" | "tv";
  /** `couch`: the root font size follows the viewport height, so everything in `rem` grows. */
  scale: "desk" | "couch";
  /** `light`: no glow, shadow, blur or entrance. */
  paint: "full" | "light";
  /** What steers the page first: a pointer, or keys that move the focus. */
  steer: "pointer" | "focus";
  /** `onscreen`: the device puts its own keyboard over the page for any field that has the focus,
   *  and that keyboard takes the arrows, so a field opens for typing only on OK. A field of its own
   *  because steering does not say it: at a desk, arrow keys steer and the same hands type. */
  keyboard: "attached" | "onscreen";
}

export const DESK: Form = { name: "desk", scale: "desk", paint: "full", steer: "pointer", keyboard: "attached" };
export const TV: Form = { name: "tv", scale: "couch", paint: "light", steer: "focus", keyboard: "onscreen" };

/** The browsers of TVs, streaming sticks and game consoles, each by a token its user agent
 *  carries. `form.test.ts` holds a real user agent for every entry. */
export const TV_BROWSERS: Readonly<Record<string, RegExp>> = {
  // A Tizen phone or watch says `Mobile`.
  samsung: /Tizen(?!.*Mobile)/,
  // LG spells it with a zero.
  lg: /Web0S/,
  androidTv: /Android.*(\bTV\b|BRAVIA|Chromecast|CrKey)/,
  // Every Fire TV model code starts with AFT. A Fire tablet's starts with KF.
  fireTv: /\bAFT[A-Z0-9]+\b/,
  hbbTv: /HbbTV/,
  // VIDAA, and any other set that names itself one.
  smartTv: /Smart-?TV/i,
  xbox: /\bXbox\b/,
  playStation: /PlayStation [45]/,
};

/**
 * The form for this page. `ui` is the `?ui=` of its address: `tv` and `web` name a form outright,
 * and any other value leaves it to the device. The keyboard is the device's own in either form.
 * The answer is never stored.
 */
export function formOf(env: { ui: string | null; packaged: boolean; userAgent: string }): Form {
  const device = env.packaged || Object.values(TV_BROWSERS).some((browser) => browser.test(env.userAgent)) ? TV : DESK;
  const named = env.ui === "tv" ? TV : env.ui === "web" ? DESK : device;
  return { ...named, keyboard: device.keyboard };
}

/**
 * Put `form` on `<html>` for the stylesheet, and stop Motion's own animations under light paint:
 * CSS cannot reach those. Call it before the tree that draws in this form renders, or the first
 * entrance has already started.
 */
export function applyForm(form: Form): void {
  Object.assign(document.documentElement.dataset, {
    form: form.name,
    scale: form.scale,
    paint: form.paint,
    steer: form.steer,
  });
  MotionGlobalConfig.skipAnimations = form.paint === "light";
}

/** The form a component draws in. `WebShell` provides the page's; without one it is the desk's. */
export const FormContext = createContext<Form>(DESK);
export const useForm = (): Form => useContext(FormContext);
