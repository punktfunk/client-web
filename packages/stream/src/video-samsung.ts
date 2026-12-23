// Video on a Samsung TV: the set's own player decodes and shows it, and this is the page's half.
//
// Access units never reach the page: the wasm session hands them to the player (`rust/emss.rs`).
// The player renders into a `<video>`, whose picture is on the TV's video layer, under the page.
// So the `<video>` sits under the video canvas, and what would cover it is see-through while it
// plays. The canvas stays where it is: it takes the pointer, and the page is measured by it.

import type { PunktfunkModule } from "./emscripten.ts";
import { tizen } from "./platform.ts";
import { CODEC_H264, CODEC_HEVC, type Decodable, type VideoSink, type VideoStats } from "./video.ts";

/** The id `rust/emss.rs` finds the `<video>` by. */
const ELEMENT_ID = "pf-player";

/** What the player is offered for: 8-bit H.264 and HEVC. The set's `isConfigSupported` says yes
 *  to every codec, so it is not asked. */
export const SAMSUNG_CODECS: Decodable = { mask: CODEC_H264 | CODEC_HEVC, tenBit: false };

/** Whether this page has Samsung's player: a Tizen set whose toolkit carries it. */
export function samsungPlayer(): boolean {
  if (!tizen()) return false;
  const toolkit = (globalThis as { tizentvwasm?: { ElementaryMediaStreamSource?: unknown } }).tizentvwasm;
  return typeof toolkit?.ElementaryMediaStreamSource === "function";
}

export class SamsungVideo implements VideoSink {
  private video: HTMLVideoElement | null = null;
  /** Puts back what `clear` changed. */
  private restore: (() => void) | null = null;
  private codec = 0;
  private width = 0;
  private height = 0;

  constructor(
    private readonly mod: PunktfunkModule,
    private readonly canvas: HTMLCanvasElement,
    /** The TV cannot show the stream's codec at its size, or not in hardware. */
    private readonly onUndecodable: (codec: number) => void,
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
    const shown: VideoFrameRequestCallback = (_now, frame) => {
      if (this.video !== video) return;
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
    video.removeAttribute("src");
    video.load();
    video.remove();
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

  /** 8-bit SDR is all this player is offered for. */
  setDynamicRange(): void {}

  snapshot(): VideoStats {
    const quality = this.video?.getVideoPlaybackQuality();
    const decoded = quality?.totalVideoFrames ?? 0;
    return {
      codec: this.codec,
      submitted: decoded,
      decoded,
      dropped: quality?.droppedVideoFrames ?? 0,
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
