// Video on a Samsung TV: the set's own player decodes and shows it, and this is the page's half.
//
// Access units never reach the page: the wasm session hands them to the player (`rust/emss.rs`).
// The player renders into a `<video>`, whose picture is on the TV's video layer, under the page.
// So the `<video>` sits under the video canvas, and what would cover it is see-through while it
// plays. The canvas stays where it is: it takes the pointer, and the page is measured by it.

import type { PunktfunkModule } from "./emscripten.ts";
import { tizen, tizenUhd } from "./platform.ts";
import { CODEC_H264, CODEC_HEVC, type Decodable, type VideoSink, type VideoStats } from "./video.ts";

/** The id `rust/emss.rs` finds the `<video>` by. */
const ELEMENT_ID = "pf-player";

/** The offer of a set that can't say what it takes without playing it. */
const UNASKED: Decodable = { mask: CODEC_H264 | CODEC_HEVC, tenBit: false };

/** How long a set may take to say. The page waits for it before it shows anything. */
const ANSWER_MS = 5000;

/** Whether this page has Samsung's player: a Tizen set whose toolkit carries it. */
export function samsungPlayer(): boolean {
  if (!tizen()) return false;
  const toolkit = (globalThis as { tizentvwasm?: { ElementaryMediaStreamSource?: unknown } }).tizentvwasm;
  return typeof toolkit?.ElementaryMediaStreamSource === "function";
}

/** Take a player's `<video>` off its source and out of the page. */
function detach(video: HTMLVideoElement): void {
  video.removeAttribute("src");
  video.load();
  video.remove();
}

/** What the player takes, asked of the player itself on an element nobody sees: codecs, bit depth
 *  and, on a UHD panel, how much larger than the page. */
export async function askSamsung(mod: PunktfunkModule): Promise<Decodable> {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let video: HTMLVideoElement | null = null;
  let late: ReturnType<typeof setTimeout> | undefined;
  const answer = await new Promise<Decodable>((resolve) => {
    mod.__pfPlayer = {
      element: () => {
        video = document.createElement("video");
        video.id = ELEMENT_ID;
        video.style.cssText = "position:absolute;visibility:hidden";
        document.body.append(video);
      },
      detach: () => {
        if (video) detach(video);
        video = null;
      },
      failed: () => {},
      redial: () => {},
      answered: (mask, tenBit, num, den) => resolve(mask ? { mask, tenBit, scale: [num, den] } : UNASKED),
    };
    late = setTimeout(() => resolve(UNASKED), ANSWER_MS);
    const [width, height] = [window.innerWidth * dpr, window.innerHeight * dpr];
    if (!mod._pf_player_ask?.(width, height, tizenUhd() ? 1 : 0)) resolve(UNASKED);
  });
  clearTimeout(late);
  // Destroys a player that never answered.
  mod._pf_player_on?.(0);
  delete mod.__pfPlayer;
  return answer;
}

export class SamsungVideo implements VideoSink {
  private video: HTMLVideoElement | null = null;
  /** Puts back what `clear` changed. */
  private restore: (() => void) | null = null;
  private codec = 0;
  private width = 0;
  private height = 0;
  /** Pictures the player composed, as the frame callback last said. The video element is never
   *  asked: `getVideoPlaybackQuality` does not return while the track is not open, and the
   *  page stays blocked. */
  private composed = 0;

  constructor(
    private readonly mod: PunktfunkModule,
    private readonly canvas: HTMLCanvasElement,
    /** The TV cannot show the stream's codec at its size, or not in hardware. */
    private readonly onUndecodable: (codec: number) => void,
    /** The TV shows the stream's codec only at the page's own size, which the host refused to
     *  change to. */
    private readonly onTooLarge: () => void,
  ) {}

  /** Take the video of the session that follows. Idempotent, as `VideoPipe.attach` is. */
  attach(): void {
    this.mod.__pfOnVideoConfig = (codec, width, height) => {
      [this.codec, this.width, this.height] = [codec, width, height];
    };
    if (this.mod.__pfPlayer) return;
    this.mod.__pfPlayer = {
      element: () => this.element(),
      detach: () => this.detach(),
      failed: (codec) => this.onUndecodable(codec),
      redial: () => this.onTooLarge(),
      answered: () => {},
    };
    this.mod._pf_player_on?.(1);
  }

  private element(): void {
    this.detach();
    this.restore ??= this.clear();
    const video = document.createElement("video");
    video.id = ELEMENT_ID;
    Object.assign(video.style, { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "contain" });
    this.canvas.before(video);
    this.video = video;
    this.composed = 0;
    const shown: VideoFrameRequestCallback = (_now, frame) => {
      if (this.video !== video) return;
      this.composed = frame.presentedFrames;
      this.mod._pf_player_shown?.(frame.mediaTime, Date.now());
      video.requestVideoFrameCallback(shown);
    };
    // Absent on a set older than Chromium 83: the overlay then has no end-to-end time.
    video.requestVideoFrameCallback?.(shown);
  }

  private detach(): void {
    const video = this.video;
    if (!video) return;
    this.video = null;
    detach(video);
  }

  /** Make the page see-through over the video layer. Opacity, not `hidden`: a hidden canvas gets
   *  no pointer events. */
  private clear(): () => void {
    const { documentElement: html, body } = document;
    const was = [this.canvas.style.opacity, html.style.background, body.style.background] as const;
    this.canvas.style.opacity = "0";
    html.style.background = body.style.background = "transparent";
    return () => ([this.canvas.style.opacity, html.style.background, body.style.background] = was);
  }

  /** The player paces its own pictures. */
  present(): void {}

  /** SDR is all this player is offered for. */
  setDynamicRange(): void {}

  /** `dropped` stays 0: the callback runs a few times a second on a TV, so it cannot count them. */
  snapshot(): VideoStats {
    return {
      codec: this.codec,
      submitted: this.composed,
      decoded: this.composed,
      dropped: 0,
      errors: 0,
      held: 0,
      uploadMs: 0,
      width: this.width,
      height: this.height,
      backend: null,
    };
  }

  /** Destroys the player: one left alive keeps one of the TV's two hardware decoders. */
  close(): void {
    this.mod._pf_player_on?.(0);
    this.restore?.();
    this.restore = null;
    delete this.mod.__pfOnVideoConfig;
    delete this.mod.__pfPlayer;
  }
}
