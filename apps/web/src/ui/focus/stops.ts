// What focus can stop on, read from the document each time it is asked: the browser's focusable
// elements, less what is hidden. Nothing registers itself.

import { type Box } from "./nearest.ts";

export interface Stop {
  readonly el: HTMLElement;
  readonly box: Box;
}

/** Focusable by Tab, so a tab list offers its open tab alone: focus opens a tab, and an arrow up
 *  from a panel must not switch it. A canvas takes focus for the stream, not for a person, and a
 *  toast is a stop only for the button on it. */
const FOCUSABLE =
  ':is(button, input, select, textarea, a[href], [tabindex="0"]):not(:disabled, [tabindex="-1"], canvas, [data-sonner-toast])';

const HIDDEN = '[inert], [aria-hidden="true"], [data-focus-skip]';

/** Everything that can lie on top of something else: the page itself, a dialog, a Select's list, a
 *  menu. Radix hides the page under its own layers, but never an `aria-live` region, so the toasts
 *  would stay in reach of a dialog without this. */
const LAYER = '[data-focus-scope], [role="dialog"], [role="listbox"], [data-radix-menu-content]';

/** The layer on top: the last in the document, since each opens in a portal at its end. */
export function topLayer(doc: Document): HTMLElement | undefined {
  return [...doc.querySelectorAll<HTMLElement>(LAYER)].at(-1);
}

export const layerOf = (el: Element): HTMLElement | null => el.closest<HTMLElement>(LAYER);

/** Whether `el` is a layer's own surface, which holds focus while nothing on it does. */
export const isLayer = (el: Element): boolean => el.matches(LAYER);

/** The stops inside `root`, in document order. An element that holds another stop is a container,
 *  a tab list or a tab's panel, and its own focus would only stand in the way. */
export function stopsIn(root: ParentNode): Stop[] {
  const shown = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.getClientRects().length > 0 && !el.closest(HIDDEN),
  );
  // Document order puts what an element holds right behind it.
  return shown
    .filter((el, i) => !(shown[i + 1] && el.contains(shown[i + 1]!)))
    .map((el) => ({ el, box: el.getBoundingClientRect() }));
}

/** A field the caret moves in: Left and Right are its own. A read-only one has no caret. */
export function isField(el: Element | null): boolean {
  if (!el || (el as HTMLInputElement).readOnly) return false;
  if (el.tagName === "INPUT") return !isTick(el) && !["button", "submit", "reset", "range"].includes((el as HTMLInputElement).type);
  return el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable === true;
}

/** A checkbox or a radio button, which the browser ticks on Space and never on Enter. */
export function isTick(el: Element | null): boolean {
  return el?.tagName === "INPUT" && ["checkbox", "radio"].includes((el as HTMLInputElement).type);
}
