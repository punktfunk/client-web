/** A running title as `GET /status` lists it: the fields read here. */
export interface RunningGame {
  app_id?: string | null;
  title: string;
  state: string;
  endable?: boolean;
  plane: string;
}

/** The running title the page names. */
export interface Live {
  title: string;
  /** Its library id. */
  id?: string;
  /** This device launched it, so End game may end it. */
  endable: boolean;
  /** A launch by this device goes back into it. The host starts a second copy of another
   *  device's game, or of one started on its own screen (`local`). */
  resumable: boolean;
}

/** The title to name of what the host has up: one this device can resume, then one it may end,
 *  then any. Anything not exited is up, as on every client. */
export function liveGame(games: readonly RunningGame[]): Live | undefined {
  const up = games
    .filter((g) => g.state !== "exited")
    .map((g): Live => {
      const endable = !!g.endable && !!g.app_id;
      return { title: g.title, ...(g.app_id ? { id: g.app_id } : {}), endable, resumable: endable && g.plane !== "local" };
    });
  return up.find((g) => g.resumable) ?? up.find((g) => g.endable) ?? up[0];
}
