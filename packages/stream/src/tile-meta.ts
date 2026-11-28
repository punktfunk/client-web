// The line under a poster's title. A twin of `pf_client_core::library_rows::tile_meta` and the
// `library::badge_label` it reads; `tile-meta.test.ts` replays the monorepo's `tile_meta` cases.

import type { LibraryEntry } from "./host.ts";
import { words } from "./words.ts";

/** Store id → its name. A brand is its own; `custom` and an unknown store are words. */
const STORES = new Map([
  ["steam", "Steam"],
  ["heroic", "Heroic"],
  ["lutris", "Lutris"],
  ["epic", "Epic"],
  ["gog", "GOG"],
  ["xbox", "Xbox"],
]);

/** "Launcher" or where the title is from, then `stat` after a dot where the sort or the row has
 *  one for it. A `custom` entry names its platform where it has one: a ROM reads "Wii". Never
 *  blank, so every tile stands one height. */
export function tileMeta(entry: Pick<LibraryEntry, "store" | "platform" | "role">, stat?: string | null): string {
  const platform = entry.platform?.trim();
  const origin =
    entry.role === "launcher"
      ? words.lib_launcher()
      : entry.store === "custom"
        ? platform || words.lib_store_custom()
        : (STORES.get(entry.store) ?? words.lib_store_other());
  return stat ? `${origin} · ${stat}` : origin;
}
