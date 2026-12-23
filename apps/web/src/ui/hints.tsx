// The row at the bottom of the frame that says what OK and Back do, as the console's hint row does:
// a glyph of whatever steers the page, and a word. Read from across a room only.

import { packaged } from "@punktfunk/stream";
import { cn } from "@unom/ui/lib/utils";
import { Circle, CornerDownLeft, X } from "lucide-react";
import { type JSX, type ReactNode, useSyncExternalStore } from "react";
import { m } from "../paraglide/messages.js";
import { backFrom } from "./focus/back.ts";
import { useForm } from "./form.ts";
import { type PadFamily, padFamily } from "./pad-family.ts";
import type { Screen } from "./types.ts";

/** OK is a controller's south button and Back its east one, whatever is engraved on them. */
const GLYPHS: Readonly<Record<PadFamily | "remote", { ok: ReactNode; back: ReactNode }>> = {
  remote: { ok: "OK", back: <CornerDownLeft className="size-3.5" /> },
  letters: { ok: "A", back: "B" },
  shapes: { ok: <X className="size-3.5" />, back: <Circle className="size-3" /> },
  nintendo: { ok: "B", back: "A" },
};

function subscribe(changed: () => void): () => void {
  const watcher = new MutationObserver(changed);
  watcher.observe(document.documentElement, { attributeFilter: ["data-steer", "data-pad"] });
  document.addEventListener("focusin", changed);
  return () => {
    watcher.disconnect();
    document.removeEventListener("focusin", changed);
  };
}

/** What steers the page now: the engine's word on `<html>` (`focus/engine.ts`). */
export const useSteer = (): string | undefined => useSyncExternalStore(subscribe, () => document.documentElement.dataset["steer"]);

/** What the focused element does with OK: its own `data-ok` word, a text field's, else picking it. */
function okWord(): string {
  const at = document.activeElement as HTMLElement | null;
  const typing = at?.dataset["typing"];
  if (typing) return typing === "open" ? m.common_done() : m.console_entry_type();
  return at?.dataset["ok"] ?? m.common_select();
}

/** What Back does from here, in the word of the button it stands for. Empty where it does nothing. */
function backWord(screen: Screen): string {
  const at = document.activeElement as HTMLElement | null;
  if (at?.dataset["typing"] === "open") return m.common_cancel();
  if (backFrom(screen) === "root" && at?.closest('[data-focus-group="nav"]')) return packaged() ? m.console_hint_quit() : "";
  switch (screen.kind) {
    case "connecting":
    case "link":
    case "seat":
    case "unlock":
    case "waiting":
      return m.common_cancel();
    case "profiles":
      return screen.cards.length ? m.common_cancel() : m.common_close();
    default:
      return m.common_back();
  }
}

/** The row keeps its place while a pointer steers, so the page does not move when a hand changes. */
export function Hints({ screen }: { screen: Screen }): JSX.Element | null {
  const couch = useForm().scale === "couch";
  const steer = useSteer();
  const pad = useSyncExternalStore(subscribe, () => document.documentElement.dataset["pad"]);
  const ok = useSyncExternalStore(subscribe, okWord);
  const back = useSyncExternalStore(subscribe, () => backWord(screen));
  if (!couch) return null;
  const glyphs = GLYPHS[pad ? padFamily(pad) : "remote"];
  return (
    <div aria-hidden="true" className={cn("flex h-11 shrink-0 items-center gap-6 px-10 text-sm text-muted-foreground", steer !== "focus" && "invisible")}>
      <Hint glyph={glyphs.ok} word={ok} />
      {back && <Hint glyph={glyphs.back} word={back} />}
    </div>
  );
}

function Hint({ glyph, word }: { glyph: ReactNode; word: string }): JSX.Element {
  return (
    <span className="flex items-center gap-2">
      <span className="grid size-6 place-items-center rounded-full border border-foreground/30 bg-foreground/10 text-[0.625rem] font-semibold text-foreground">{glyph}</span>
      {word}
    </span>
  );
}
