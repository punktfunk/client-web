// When a text field opens for typing, on a device whose own keyboard appears for whatever field
// has the focus and takes the arrows (`Form.keyboard`). There a field is a stop like a button:
// arrows pass over it, OK opens it, and the set's keyboard hands it back.

/** `open`: the field takes text now. `done`: typing is over and what was typed counts.
 *  `cancel`: typing is over. `pass`: the key is not the field's to answer. */
export type Typing = "open" | "done" | "cancel" | "pass";

/** The part of a `KeyboardEvent` this reads. */
export type TypingKey = Pick<KeyboardEvent, "key" | "keyCode" | "isComposing" | "repeat">;

/** Samsung's keyboard sends its Done and Cancel to the field by these codes. */
const DONE = 65376;
const CANCEL = 65385;

/** What `e` does to a field that is `open` for typing, or not; `back` says it is a remote's Back. An
 *  arrow is never answered: one that reaches an open field means the set's keyboard is gone, and it
 *  walks on. */
export function typingKey(open: boolean, e: TypingKey, back: boolean): Typing {
  if (e.isComposing || e.keyCode === 229) return "pass";
  if (!open) return e.key === "Enter" && !e.repeat ? "open" : "pass";
  if (e.key === "Enter" || e.key === "Select" || e.keyCode === DONE) return "done";
  if (e.key === "Escape" || e.key === "Cancel" || e.keyCode === CANCEL || back) return "cancel";
  return "pass";
}
