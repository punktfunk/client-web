// The plane through the page server, over a WebSocket: the carrier where UDP does not reach the
// host. The server dials the plane over WebTransport, pinned to the hash this page verified, and
// moves bytes both ways; `frame.ts` is the whole contract between the two.

import type { Carrier, Transfer } from "../emscripten.ts";
import { BiMux } from "./bi.ts";
import type { Feed } from "./feed.ts";
import { decode, encode, type Frame, TAG } from "./frame.ts";
import { hostWord } from "../words.ts";

/** The page server's own refusals, by their private close code: `server/src/say.rs` sends these,
 *  with the English as the reason. */
const SERVER_REFUSED: Readonly<Record<number, string>> = {
  4001: "browser_server_pass_unknown",
  4002: "browser_server_pairing_over",
  4003: "browser_server_streams_full",
  4004: "browser_server_pairing_full",
  4005: "browser_server_pairing_here",
  4006: "browser_server_pairing_hourly",
};

/** How often the bridge is pinged. The round trip it measures is what `rttUs` reports. */
const PING_MS = 1000;
/** Pings in a row without a pong before the bridge counts as gone. Counted rather than timed: a
 *  background tab's slowed timer sends fewer pings and never trips it. */
const UNANSWERED = 10;
/** `WebSocket.OPEN`. */
const OPEN = 1;

/** The page server's bridge (`w/<id>`, `wa/<ip:port>`, relative to the page, like the API routes)
 *  as a socket URL that dials the plane at `port`, pinned to `certHash`. */
export function bridgeUrl(bridge: string, port: number, certHash: string, page = location.href): string {
  const url = new URL(bridge, page);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.search = `port=${port}&hash=${certHash}`;
  return url.href;
}

export class WsCarrier implements Carrier {
  private ws: WebSocket | null = null;
  private live = false;
  private ctl = false;
  private ping: ReturnType<typeof setInterval> | undefined;
  /** The smoothed pong round trip, and the bridge's own round trip to the host, in µs. */
  private rtt = 0;
  private bridgeRtt = 0;
  /** Pings since the last pong; `-1` until the first, while the server is still dialling. */
  private unanswered = -1;
  private readonly bi: BiMux;

  constructor(
    private readonly feed: Feed,
    private readonly url: string,
    /** This browser's pass when it covers the host: the paired pool. Without one, the pairing
     *  pool, which reaches only the plane the host published. */
    private readonly pass: Uint8Array | null = null,
  ) {
    this.bi = new BiMux(
      (f) => this.send(f),
      (stream) => {
        if (this.live) this.feed.transfer?.(stream);
      },
    );
  }

  open(): Promise<void> {
    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    return new Promise((resolve, reject) => {
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.live = true;
        // First, before anything else: which of the bridge's two pools this session is for.
        this.send(this.pass ? { tag: TAG.PASS, pass: this.pass } : { tag: TAG.PAIR });
        this.ping = setInterval(() => {
          // A dead TCP leg says nothing: no pongs is how it shows, and it ends as a lost connection.
          if (this.unanswered >= UNANSWERED) return this.end(-1, "");
          if (this.unanswered >= 0) this.unanswered++;
          this.send({ tag: TAG.PING, sentMs: performance.now() });
        }, PING_MS);
        this.openControl();
        resolve();
      };
      ws.onmessage = (e: MessageEvent<ArrayBuffer>) => {
        if (this.ws === ws) this.receive(new Uint8Array(e.data));
      };
      // `error` always comes before `close` and says less, so `close` speaks for both.
      ws.onclose = (e) => {
        if (this.ws !== ws) return;
        const live = this.live;
        this.stop();
        // No tag 3 first: the host never said why, which to the engine is a lost connection. The
        // page server may have: a refusal of its own, worded here.
        if (live) return this.feed.closed(-1, hostWord(SERVER_REFUSED[e.code], null, e.reason));
        console.error("punktfunk: bridge closed before it opened", e.code, e.reason);
        reject(new Error(`bridge closed with ${e.code} before it opened`));
      };
    });
  }

  sendDatagram(bytes: Uint8Array): boolean {
    if (!this.live) return false;
    this.send({ tag: TAG.DATAGRAM, bytes });
    return true;
  }

  // The bridge opens the host's control stream on the first tag 1, so it carries the stream-type
  // byte every punktfunk/2 stream opens with; the control stream's is 0.
  openControl(): void {
    if (!this.live || this.ctl) return;
    this.ctl = true;
    this.send({ tag: TAG.CONTROL, bytes: new Uint8Array([0]) });
    this.feed.controlReady();
  }

  sendControl(bytes: Uint8Array): void {
    if (this.ctl) this.send({ tag: TAG.CONTROL, bytes });
  }

  openTransfer(): Promise<Transfer> {
    if (!this.live) return Promise.reject(new Error("bridge not open"));
    return Promise.resolve(this.bi.open());
  }

  // Tag 3 carries the close code to the host: `QUIT_CLOSE_CODE` ends the title, 0 leaves it running.
  close(code?: number): void {
    const ws = this.ws;
    const live = this.live;
    this.stop();
    if (live) ws?.send(encode({ tag: TAG.CLOSE, code: code ?? 0, reason: "" }));
    ws?.close(1000);
  }

  rttUs(): number {
    return this.rtt ? this.rtt + this.bridgeRtt : 0;
  }

  private receive(msg: Uint8Array): void {
    const f = decode(msg);
    if (!f) return this.end(-1, "");
    switch (f.tag) {
      case TAG.DATAGRAM:
        return this.feed.datagram(f.bytes);
      case TAG.CONTROL:
        return this.feed.control(f.bytes);
      case TAG.UNI:
        return this.feed.uni(f.bytes);
      case TAG.BI:
        return this.bi.receive(f.id, f.flags, f.bytes);
      case TAG.CLOSE:
        return this.end(f.code, f.reason);
      case TAG.PING: {
        // A bare ping asks nothing of the page: the server's own WebSocket pings keep the line up.
        if (f.bridgeRttUs === undefined) return;
        this.unanswered = 0;
        const sample = Math.round((performance.now() - f.sentMs) * 1000);
        this.rtt = this.rtt ? Math.round(this.rtt + (sample - this.rtt) / 8) : sample;
        this.bridgeRtt = f.bridgeRttUs;
        return;
      }
    }
  }

  /** The session is over: say so once, and let the socket go. A page may close a socket only
   *  with 1000 or 3000–4999, and the server reads the session's code from tag 3, not this. */
  private end(code: number, reason: string): void {
    const ws = this.ws;
    this.stop();
    ws?.close(1000);
    this.feed.closed(code, reason);
  }

  private send(f: Frame): void {
    if (this.ws?.readyState === OPEN) this.ws.send(encode(f));
  }

  private stop(): void {
    clearInterval(this.ping);
    this.bi.closeAll();
    this.ws = null;
    this.live = false;
    this.ctl = false;
    this.rtt = 0;
    this.bridgeRtt = 0;
    this.unanswered = -1;
  }
}
