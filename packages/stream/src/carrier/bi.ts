// Bidirectional stream multiplexer over `TAG.BI` frames, shared by `WsCarrier` and `RtcCarrier`.
// Even stream IDs are opened by the browser; odd stream IDs are opened by the host.

import { BI_FIN, BI_RESET, type Frame, TAG } from "./frame.ts";

/** One bidirectional byte stream (matching `WebTransportBidirectionalStream`). */
export interface BiStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
}

/** Chunk size for outbound `TAG.BI` writes: fits comfortably under WebRTC's 256 KiB SCTP cap
 *  and lets control frames interleave cleanly. */
const BI_CHUNK = 64 * 1024;
const MAX_OPEN_BI = 16;

interface StreamSlot {
  ctrl: ReadableStreamDefaultController<Uint8Array>;
  closed: boolean;
}

export class BiMux {
  private nextId = 0;
  private readonly reads = new Map<number, StreamSlot>();
  private readonly send: (f: Frame) => void;
  private readonly onInbound: (stream: BiStream) => void;

  constructor(send: (f: Frame) => void, onInbound: (stream: BiStream) => void) {
    this.send = send;
    this.onInbound = onInbound;
  }

  /** Open a new browser-initiated bidirectional stream (even ID). */
  open(): BiStream {
    if (this.reads.size >= MAX_OPEN_BI) {
      throw new Error("too many open bidirectional streams");
    }
    const id = this.nextId;
    this.nextId = (this.nextId + 2) >>> 0;
    return this.create(id);
  }

  /** Deliver an inbound `TAG.BI` frame from the bridge. */
  receive(id: number, flags: number, bytes: Uint8Array): void {
    let slot = this.reads.get(id);
    if (!slot) {
      // Only host-initiated (odd) IDs may open a fresh inbound stream.
      if ((id & 1) === 0 || (flags & BI_RESET) !== 0) return;
      if (this.reads.size >= MAX_OPEN_BI) {
        this.send({ tag: TAG.BI, id, flags: BI_RESET, bytes: new Uint8Array(0) });
        return;
      }
      const stream = this.create(id);
      slot = this.reads.get(id)!;
      this.onInbound(stream);
    }
    if ((flags & BI_RESET) !== 0) {
      if (!slot.closed) {
        slot.closed = true;
        this.reads.delete(id);
        try {
          slot.ctrl.error(new Error("stream reset"));
        } catch {
          // Already errored or closed.
        }
      }
      return;
    }
    if (bytes.length > 0 && !slot.closed) {
      try {
        slot.ctrl.enqueue(new Uint8Array(bytes));
      } catch {
        slot.closed = true;
        this.reads.delete(id);
      }
    }
    if ((flags & BI_FIN) !== 0 && !slot.closed) {
      slot.closed = true;
      this.reads.delete(id);
      try {
        slot.ctrl.close();
      } catch {
        // Already closed.
      }
    }
  }

  /** Abort all open readable halves when the underlying carrier closes. */
  closeAll(): void {
    for (const [id, slot] of this.reads) {
      if (!slot.closed) {
        slot.closed = true;
        try {
          slot.ctrl.error(new Error("carrier closed"));
        } catch {
          // Ignore.
        }
      }
      this.reads.delete(id);
    }
  }

  private create(id: number): BiStream {
    let slot!: StreamSlot;
    const readable = new ReadableStream<Uint8Array>({
      start: (ctrl) => {
        slot = { ctrl, closed: false };
        this.reads.set(id, slot);
      },
      cancel: () => {
        slot.closed = true;
        this.reads.delete(id);
      },
    });
    let ended = false;
    const writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        if (ended) return;
        for (let at = 0; at < chunk.length; at += BI_CHUNK) {
          this.send({ tag: TAG.BI, id, flags: 0, bytes: chunk.subarray(at, Math.min(chunk.length, at + BI_CHUNK)) });
        }
      },
      close: () => {
        if (ended) return;
        ended = true;
        this.send({ tag: TAG.BI, id, flags: BI_FIN, bytes: new Uint8Array(0) });
      },
      abort: () => {
        if (ended) return;
        ended = true;
        this.send({ tag: TAG.BI, id, flags: BI_RESET, bytes: new Uint8Array(0) });
      },
    });
    return { readable, writable };
  }
}
