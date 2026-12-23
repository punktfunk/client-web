// Which covers are read, and when: the ones a tile on the page is waiting for, a few at a time. A
// tile that leaves the page before its read starts takes the read with it, so a fast scroll through
// a large library reads what it stops at and not what it passes.

import type { LibraryEntry } from "@punktfunk/stream";

/** Covers read at once: a screenful soon, with the host's other requests still in between. */
export const READS_AT_ONCE = 6;

export class CoverReads {
  /** One object for each tile that waits, oldest first: two tiles may wait for one title. */
  private readonly waiting = new Set<{ entry: LibraryEntry }>();
  private reading = 0;
  private readonly read: (entry: LibraryEntry) => Promise<void> | null;

  /** `read` starts a cover's read, or answers `null` when that title has none to start now: its
   *  cover is there, on its way or missing, or the host is not connected. It never rejects. */
  constructor(read: (entry: LibraryEntry) => Promise<void> | null) {
    this.read = read;
  }

  /** A tile waits for `entry`'s cover, until it calls the function this returns. */
  want(entry: LibraryEntry): () => void {
    const tile = { entry };
    this.waiting.add(tile);
    this.next();
    return () => void this.waiting.delete(tile);
  }

  /** Start what may start. Also for the owner to call when `read`'s answer may have changed. */
  next(): void {
    for (const { entry } of this.waiting) {
      if (this.reading >= READS_AT_ONCE) return;
      const read = this.read(entry);
      if (!read) continue;
      this.reading++;
      void read.finally(() => {
        this.reading--;
        this.next();
      });
    }
  }
}
