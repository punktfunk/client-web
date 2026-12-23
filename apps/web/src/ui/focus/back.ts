// What Back does on each screen: the Escape key, a remote's Back and a controller's east button.
// An open dialog or menu closes itself on Escape first, so this table is what is left to do.

import type { Actions, Screen } from "../types.ts";

/** An action to run; `root` when nothing lies behind the screen; `none` where Back is not the
 *  page's to answer. */
export type Back = ((actions: Actions) => void) | "root" | "none";

/** The screen's own Back or Cancel button, as a value. A new `Screen` kind fails to compile here
 *  until it says what Back does on it. */
export function backFrom(screen: Screen): Back {
  switch (screen.kind) {
    case "home":
    case "library":
      return "root";
    case "settings":
      return (a) => a.openSettings(false);
    case "waiting":
      return (a) => a.cancelRequest();
    case "link":
      return (a) => a.followLink(false);
    case "streaming": {
      const open = screen.menu;
      return (a) => a.openMenu(!open);
    }
    case "accept":
    case "connecting":
    case "pair":
    case "profiles":
    case "seat":
    case "unlock":
    case "trust":
    case "error":
      return (a) => a.back();
    // The gamepad console answers its own keys.
    case "console":
      return "none";
  }
}
