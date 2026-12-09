// Where the console's settings and the page's meet: size, refresh rate and bitrate, the three
// the page's own stream reads. The console keeps them under its own keys (`pf-client-core`).

import type { Settings } from "@punktfunk/stream";

/** What the page changes after the console moved the setting, under the page's names. */
export type PagePatch = Pick<Partial<Settings>, "width" | "height" | "fps" | "bitrateKbps">;

/**
 * The console's start values for the page's choices. A page size above 0 is a fixed size, so the
 * console's Match window leaves its row; 0 is Native or Automatic on both sides.
 */
export function startMode(page: Pick<Settings, "width" | "height" | "fps" | "bitrateKbps">): Record<string, unknown> {
  return {
    width: page.width,
    height: page.height,
    refresh_hz: page.fps,
    bitrate_kbps: page.bitrateKbps,
    ...(page.width > 0 ? { match_window: false } : {}),
  };
}

/**
 * What the player changed between two console snapshots, as a patch for the page. The console has
 * no Native refresh on the page, so a rate of 0 is not forwarded.
 */
export function pageSettings(now: Record<string, unknown>, was: Record<string, unknown>): PagePatch {
  const n = (s: Record<string, unknown>, k: string) => (typeof s[k] === "number" ? (s[k] as number) : undefined);
  const out: PagePatch = {};
  const [width, height] = [n(now, "width"), n(now, "height")];
  if (width !== undefined && height !== undefined && (width !== n(was, "width") || height !== n(was, "height"))) {
    out.width = width;
    out.height = height;
  }
  const fps = n(now, "refresh_hz");
  if (fps && fps !== n(was, "refresh_hz")) out.fps = fps;
  const bitrate = n(now, "bitrate_kbps");
  if (bitrate !== undefined && bitrate !== n(was, "bitrate_kbps")) out.bitrateKbps = bitrate;
  return out;
}
