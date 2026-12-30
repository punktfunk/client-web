// The bridge's two-way streams, over `TAG.BI` frames. Even ids are the page's own, odd ones the
// host's. `server/src/bridge.rs` is the other end.

import type { Transfer } from "../emscripten.ts";
import { BI_FIN, BI_MORE, BI_RESET, type Frame, TAG } from "./frame.ts";

/** The bytes of one frame, and the most frames of a stream the other end has not taken yet. The
 *  picture and the keys share the socket: 128 KiB is what they may have to wait behind. */
export const BI_CHUNK = 16 * 1024;
export const BI_WINDOW = 8;
const MAX_OPEN = 16;

export class BiMux {
  /** Each end's next id. They only rise: a frame under an older one trails a stream that is over. */
  private nextId = 0;
  private nextHostId = 1;
  private readonly open_ = new Map<number, BiStream>();

  constructor(
    private readonly send: (f: Frame) => void,
    private readonly onInbound: (stream: Transfer) => void,
  ) {}

  /** Open a stream to the host. */
  open(): Transfer {
    if (this.open_.size >= MAX_OPEN) throw new Error("too many open streams");
    const id = this.nextId;
    this.nextId += 2;
    return this.create(id);
  }

  /** One frame from the bridge. */
  receive(id: number, flags: number, bytes: Uint8Array): void {
    let stream = this.open_.get(id);
    if (!stream) {
      if (id % 2 === 0 || id < this.nextHostId || flags & BI_RESET) return;
      this.nextHostId = id + 2;
      if (this.open_.size >= MAX_OPEN) return this.send({ tag: TAG.BI, id, flags: BI_RESET, bytes: new Uint8Array(0) });
      stream = this.create(id);
      this.onInbound(stream);
    }
    stream.receive(flags, bytes);
  }

  /** The session is over, and every stream with it. */
  closeAll(): void {
    for (const stream of [...this.open_.values()]) stream.fail("the session closed");
  }

  private create(id: number): BiStream {
    const stream = new BiStream(
      (flags, bytes = new Uint8Array(0)) => this.send({ tag: TAG.BI, id, flags, bytes }),
      () => this.open_.delete(id),
    );
    this.open_.set(id, stream);
    return stream;
  }
}

class BiStream implements Transfer {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  private from!: ReadableStreamDefaultController<Uint8Array>;
  private to!: WritableStreamDefaultController;
  /** Frames the other end still takes. */
  private room = BI_WINDOW;
  private wake: (() => void) | null = null;
  /** Halves that still run. */
  private halves = 2;

  constructor(
    private readonly send: (flags: number, bytes?: Uint8Array) => void,
    private readonly over: () => void,
  ) {
    this.readable = new ReadableStream({
      start: (c) => void (this.from = c),
      cancel: () => this.reset(),
    });
    this.writable = new WritableStream({
      start: (c) => void (this.to = c),
      write: (chunk) => this.write(chunk),
      close: () => {
        this.send(BI_FIN);
        this.ended();
      },
      abort: () => this.reset(),
    });
  }

  receive(flags: number, bytes: Uint8Array): void {
    if (flags & BI_RESET) return this.fail("the other end gave up");
    if (flags & BI_MORE) {
      this.room++;
      this.wake?.();
    }
    if (bytes.length) {
      this.from.enqueue(bytes.slice());
      this.send(BI_MORE);
    }
    if (flags & BI_FIN) {
      this.from.close();
      this.ended();
    }
  }

  fail(why: string): void {
    if (!this.halves) return;
    this.halves = 0;
    this.over();
    this.from.error(new Error(why));
    this.to.error(new Error(why));
    this.wake?.();
  }

  private async write(chunk: Uint8Array): Promise<void> {
    for (let at = 0; at < chunk.length; at += BI_CHUNK) {
      while (!this.room && this.halves) await new Promise<void>((go) => (this.wake = go));
      if (!this.halves) return;
      this.room--;
      this.send(0, chunk.subarray(at, at + BI_CHUNK));
    }
  }

  /** Give the stream up, both ways. */
  private reset(): void {
    if (!this.halves) return;
    this.send(BI_RESET);
    this.fail("given up");
  }

  private ended(): void {
    if (this.halves && !--this.halves) this.over();
  }
}
