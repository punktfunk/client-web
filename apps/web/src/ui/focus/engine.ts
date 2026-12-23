// Arrow keys, a TV remote and a controller steer the page.
//
// Real DOM focus is the cursor and the keyboard event is the common language. A button stays a
// button and a component that answers a key keeps it: this listens last and acts on what nobody
// took. A remote already sends keys, and `pad.ts` turns a controller into them, so there is one
// path for all three. Nothing registers: the stops are the document's own focusable elements,
// measured when a key asks.
//
// The marks a page can carry:
//   data-focus-scope   a layer; arrows stay inside the topmost one
//   data-focus-group   a region an arrow leaves only at its edge, and comes back to where it was
//                      (`page` holds the screen, `nav` the navigation)
//   data-autofocus     where focus starts on a screen: this element, or the first stop inside it
//   data-focus-skip    not a stop, nor is anything inside
//   data-focus-hold    while present, the controller is not the page's (a shortcut is recorded)
//   data-pf-keys       `local`: the page's own over a stream. Keys on it stay here, and while one is
//                      open so do the controllers (`pageHasPads`)
//
// `data-steer` on <html> says what is steering: `focus` after a key or a controller, `pointer`
// after a mouse or a finger. Focus only moves by itself while it is `focus`. `data-pad` beside it is
// the kind of the controller that pressed last, and is absent once a key or a remote does.

import { padKind, pageHasPads, tvBack } from "@punktfunk/stream";
import type { Actions, Screen } from "../types.ts";
import { backAtRoot, backFrom } from "./back.ts";
import { around, aside, type Box, closest, type Direction, nearest } from "./nearest.ts";
import { type PadPress, watchPads } from "./pad.ts";
import { isField, isLayer, isTick, layerOf, type Stop, stopsIn, topLayer } from "./stops.ts";

const ARROWS: Readonly<Record<string, Direction>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** Controls that use Up and Down for what Enter, or Left and Right, does too: a closed Select and a
 *  closed menu button open, a slider steps. Someone with only arrows could never get past one. */
const TAKES_VERTICAL = '[role="slider"], [role="combobox"][aria-expanded="false"], [aria-haspopup="menu"][aria-expanded="false"]';

const MENU = "[data-radix-menu-content]";
const PAGE = '[data-focus-group="page"]';
const NAV = '[data-focus-group="nav"]';

/** Keys the page keeps while a stream is up; everything else on it is the game's. */
const LOCAL_KEYS = '[data-pf-keys="local"]';

/** Steer the page by focus. `screen` and `actions` are read at each press. `leave` asks whether to
 *  leave the app; none in a browser. Returns the uninstall. */
export function installFocus(screen: () => Screen, actions: () => Actions, leave?: () => void): () => void {
  const root = document.documentElement;
  root.dataset["steer"] ??= "pointer";
  const steering = () => root.dataset["steer"] === "focus";
  const steer = (by: "focus" | "pointer") => {
    if (root.dataset["steer"] !== by) root.dataset["steer"] = by;
  };

  /** The element this engine put focus on. One reached by Tab or a click keeps all its keys. */
  let placed: Element | null = null;
  /** Where focus last was, measured while it was there. */
  let last: { el: HTMLElement; box: Box; layer: Element | null; kind: Screen["kind"] } | null = null;
  /** What last had focus in a region, and in a layer. */
  const memory = new WeakMap<Element, HTMLElement>();

  const remember = () => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || adrift(el)) return;
    const layer = layerOf(el);
    const group = groupOf(el);
    if (layer) memory.set(layer, el);
    if (group) memory.set(group, el);
    last = { el, box: el.getBoundingClientRect(), layer, kind: screen().kind };
  };

  const focus = ({ el }: Stop) => {
    placed = el;
    // `focusVisible`: a controller is not a keyboard to the browser, which would draw no ring.
    el.focus({ preventScroll: true, focusVisible: true });
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    remember();
  };

  /** The stops an arrow may reach: the top layer's, and over the page alone the toasts' too. */
  const reach = (): Stop[] => {
    const layer = topLayer(document);
    if (!layer) return [];
    const toasts = layer.querySelector(PAGE) ? [...document.querySelectorAll('[data-focus-group="toast"]')] : [];
    return [layer, ...toasts].flatMap(stopsIn);
  };

  /** Where focus starts among `stops`: what the page marks, else its first stop. */
  const first = (stops: readonly Stop[]): Stop | undefined => {
    const page = document.querySelector(PAGE);
    const body = page && stops.some((s) => page.contains(s.el)) ? stops.filter((s) => page.contains(s.el)) : stops;
    return body.find((s) => s.el.closest("[data-autofocus]")) ?? body[0];
  };

  /** Where focus goes when nothing holds it: back under a layer that closed, next to an element
   *  that left the same screen, else where the screen starts. `starts` are the stops for the last
   *  two, which nobody chose. */
  const recover = (stops: readonly Stop[], starts = stops): Stop | undefined => {
    const layer = topLayer(document);
    if (last?.kind === screen().kind) {
      const same = last.layer === layer;
      const kept = !same && layer ? stops.find((s) => s.el === memory.get(layer)) : undefined;
      const beside = same ? closest(last.box, starts) : undefined;
      if (kept ?? beside) return kept ?? beside;
    }
    return first(starts);
  };

  /** The stop focus is on; none for the body, a dialog's surface or a control that got disabled. */
  const current = (stops: readonly Stop[]) => stops.find((s) => s.el === document.activeElement);

  const enter = (group: Element | null, stops: readonly Stop[]): Stop | undefined =>
    stops.find((s) => group && s.el === memory.get(group)) ??
    stops.find((s) => s.el.getAttribute("aria-current") === "page") ??
    first(stops);

  const next = (from: Stop, stops: readonly Stop[], dir: Direction): Stop | undefined => {
    const home = groupOf(from.el);
    // Left and Right stay in the row: out of line by the element's own height at most, and never
    // to another row of the same list, though that one may reach further.
    const sideways = dir === "left" || dir === "right";
    const inRow = (s: Stop) => {
      const off = aside(from.box, s.box, dir);
      const list = listOf(from.el);
      return off === 0 || (off <= from.box.bottom - from.box.top && !(list && listOf(s.el) === list));
    };
    const found = nearest(from.box, stops.filter((s) => groupOf(s.el) === home && (!sideways || inRow(s))), dir);
    if (found) return found;
    const others = [...new Set(stops.map((s) => groupOf(s.el)))]
      .filter((group) => group !== home)
      .map((group) => {
        const own = stops.filter((s) => groupOf(s.el) === group);
        return { group, own, box: around(own) };
      });
    const region = nearest(from.box, others, dir);
    return region && enter(region.group, region.own);
  };

  /** An arrow. `false` when nothing lies that way. */
  const move = (dir: Direction): boolean => {
    steer("focus");
    const stops = reach();
    const from = current(stops);
    const to = from ? next(from, stops, dir) : recover(stops);
    if (to) focus(to);
    return !!to;
  };

  /** Give focus a place when it has none. Never under a pointer, and never the navigation, unless
   *  that is what a closed dialog was opened over. */
  const settle = () => {
    const s = screen();
    if (!steering() || !adrift(document.activeElement)) return;
    if (s.kind === "console" || (s.kind === "streaming" && !s.menu)) return;
    // A menu's rows are its own to move between, and it starts on the first one by itself unless
    // it took the press that opened it for a pointer's.
    if (document.activeElement?.matches(MENU)) return void send("keydown", "ArrowDown");
    const stops = reach();
    const to = recover(stops, stops.filter((s) => !s.el.closest(NAV)));
    if (to) focus(to);
  };

  /** Whether a key on `at` is the stream's: it is up, and no menu or dialog over it has focus. */
  const theGames = (at: EventTarget | null): boolean =>
    screen().kind === "streaming" && !(at instanceof Element && at.closest(LOCAL_KEYS));

  /** `false` when Back has nothing to do, so the key stays the browser's. */
  const back = (): boolean => {
    const to = backFrom(screen());
    if (to === "none") return false;
    if (to !== "root") {
      to(actions());
      return true;
    }
    const step = backAtRoot({ steering: steering(), onNav: !!document.activeElement?.closest(NAV), app: !!leave });
    if (step === "leave") leave?.();
    if (step !== "nav") return step === "leave";
    const nav = reach().filter((s) => s.el.closest(NAV));
    const stop = nav[0] && enter(groupOf(nav[0].el), nav);
    if (stop) focus(stop);
    return !!stop;
  };

  /** Send a key as a keyboard would. `false` when a component took it. */
  const send = (type: "keydown" | "keyup", key: string, repeat = false): boolean =>
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent(type, { key, code: key, repeat, bubbles: true, cancelable: true, composed: true }),
    );

  // --- keys ------------------------------------------------------------------------------
  const typing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
  const modified = (e: KeyboardEvent) => e.ctrlKey || e.altKey || e.metaKey || e.shiftKey;

  /** Before the components: an arrow that would be swallowed by the control it should leave. */
  const onKeyFirst = (e: KeyboardEvent) => {
    if (theGames(e.target)) return;
    // A controller's keys are the page's own events.
    if (e.isTrusted) delete root.dataset["pad"];
    // What the key is about to remove is measured while it is still there.
    remember();
    const dir = ARROWS[e.key];
    if ((dir !== "up" && dir !== "down") || typing(e) || modified(e)) return;
    if (e.target !== placed || !placed?.matches(TAKES_VERTICAL)) return;
    e.stopImmediatePropagation();
    if (move(dir)) e.preventDefault();
  };

  /** After the components: what none of them took. */
  const onKey = (e: KeyboardEvent) => {
    if (typing(e) || screen().kind === "console") return;
    const at = e.target as Element | null;
    if (tvBack(e)) {
      if (e.defaultPrevented) return;
      // Handled here and only here: the stream's listener reads Back as the menu's toggle and
      // would undo it. An open layer knows Escape, not a remote's key, so it hears that first.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      steer("focus");
      if (theGames(at)) back();
      else send("keydown", "Escape");
      return;
    }
    if (modified(e)) return;
    const dir = ARROWS[e.key];
    if (dir) {
      // An empty field has no caret to move, so there Left and Right leave it too.
      const caret = isField(at) && (dir === "left" || dir === "right") && (at as HTMLInputElement).value !== "";
      if (theGames(at) || caret) return;
      steer("focus");
      if (!e.defaultPrevented && move(dir)) e.preventDefault();
      return;
    }
    if (e.defaultPrevented || e.repeat) return;
    if (e.key === "Enter" && isTick(at)) {
      e.preventDefault();
      (at as HTMLElement).click();
    } else if (e.key === "Escape") {
      const s = screen();
      if (s.kind === "streaming" && !s.menu) return;
      // The browser empties a search field on Escape. The next one goes back.
      if (e.isTrusted && at instanceof HTMLInputElement && at.type === "search" && at.value && !at.readOnly) return;
      if (back()) e.preventDefault();
    }
  };

  // --- the controller --------------------------------------------------------------------------
  const overStream = () => {
    const s = screen();
    return s.kind === "streaming" || (s.kind === "settings" && s.streaming);
  };

  /** The page's to read: in front, no stream forwarding the pads to its host, nothing recording. */
  const padsOurs = () =>
    screen().kind !== "console" &&
    (!overStream() || pageHasPads()) &&
    document.hasFocus() &&
    !document.querySelector("[data-focus-hold]");

  const onPad = ({ key, down, repeat }: PadPress) => {
    const at = document.activeElement as HTMLElement | null;
    // With focus on the picture, a key sent there would be forwarded to the host as a keyboard's.
    const onPicture = overStream() && !at?.closest(LOCAL_KEYS);
    if (!down) return onPicture ? undefined : void send("keyup", key);
    const shown = steering();
    steer("focus");
    const pad = navigator.getGamepads().find((g) => g?.mapping === "standard" && (g.buttons.some((b) => b.pressed) || g.axes.some((a) => Math.abs(a) > 0.4)));
    if (pad) root.dataset["pad"] = padKind(pad.id);
    if (onPicture && key === "Escape") return void back();
    if (!onPicture && key !== "Enter") return void send("keydown", key, repeat);
    // The first press after a mouse shows where focus is; nobody presses what they cannot see.
    if (onPicture || !shown || !at || adrift(at)) {
      const stops = reach();
      const show = current(stops) ?? recover(stops);
      if (show) focus(show);
      return;
    }
    // A keyboard's Enter clicks; a sent one does not. A Select's option picks on the key itself.
    if (send("keydown", key) && at.isConnected && at.getAttribute("role") !== "option") at.click();
  };

  // --- the pointer ------------------------------------------------------------------------
  let mouse: readonly [number, number] | null = null;
  const onPointer = (e: PointerEvent) => {
    // Motion sends a pointer press of its own when Enter is pressed on a button.
    if (!e.isTrusted) return;
    if (e.type === "pointermove") {
      // A page that moves under a still mouse sends moves too.
      const was = mouse;
      mouse = [e.screenX, e.screenY];
      if (!was || (was[0] === mouse[0] && was[1] === mouse[1])) return;
    }
    steer("pointer");
  };

  // --- focus that lost its element --------------------------------------------------------
  let due = 0;
  const later = () => {
    if (due || !steering()) return;
    // A frame on: React's autofocus and a closing Radix layer place focus themselves first.
    due = requestAnimationFrame(() => {
      due = 0;
      settle();
    });
  };
  const watcher = new MutationObserver(later);
  const onFocus = () => {
    remember();
    if (adrift(document.activeElement)) later();
  };

  window.addEventListener("keydown", onKeyFirst, true);
  window.addEventListener("keydown", onKey);
  document.addEventListener("focusin", onFocus);
  window.addEventListener("pointermove", onPointer, { passive: true });
  window.addEventListener("pointerdown", onPointer, { passive: true });
  watcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "inert", "aria-hidden"] });
  const stopPads = watchPads(padsOurs, onPad);
  later();
  return () => {
    window.removeEventListener("keydown", onKeyFirst, true);
    window.removeEventListener("keydown", onKey);
    document.removeEventListener("focusin", onFocus);
    window.removeEventListener("pointermove", onPointer);
    window.removeEventListener("pointerdown", onPointer);
    watcher.disconnect();
    cancelAnimationFrame(due);
    stopPads();
  };
}

/** Focus that is nowhere a person can see: the body, a disabled control, a dialog's own surface, or
 *  the stream's canvas, which keeps it after the stream is over. */
const adrift = (el: Element | null): boolean =>
  !el || el.matches(":disabled") || isLayer(el) || !(layerOf(el) || groupOf(el));

const groupOf = (el: Element): Element | null => el.closest("[data-focus-group]");
const listOf = (el: Element): Element | null => el.closest("ul, ol");
