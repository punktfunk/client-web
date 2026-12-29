import { test } from "node:test";
import assert from "node:assert/strict";
import { BiMux, type BiStream } from "./carrier/bi.ts";
import {
  CLIP_FETCH_DENIED,
  CLIP_FETCH_OK,
  CLIP_FETCH_STALE,
  CLIP_FILE_INDEX_NONE,
  encodeClipFetchHdr,
  encodeClipFetchStream,
  runClipFetch,
  serveClipFetch,
  WIRE_TEXT_MIME,
} from "./clipwire.ts";

/** Pair of in-memory `BiStream`s wired back-to-back through two `BiMux`es. */
function pair(): { open: () => BiStream; onInbound: (fn: (s: BiStream) => void) => void } {
  let handler: ((s: BiStream) => void) | null = null;
  let bMux!: BiMux;
  const aMux = new BiMux(
    (f) => {
      if (f.tag === 7) bMux.receive(f.id ^ 1, f.flags, f.bytes);
    },
    () => {},
  );
  bMux = new BiMux(
    (f) => {
      if (f.tag === 7) aMux.receive(f.id ^ 1, f.flags, f.bytes);
    },
    (s) => handler?.(s),
  );
  return { open: () => aMux.open(), onInbound: (fn) => (handler = fn) };
}

test("encodeClipFetchStream and encodeClipFetchHdr match punktfunk-core v2 framing", () => {
  const req = encodeClipFetchStream({ seq: 1, fileIndex: CLIP_FILE_INDEX_NONE, mime: "text/plain" });
  // STREAM_TRANSFER (0x02), MSG_CLIP_FETCH (varint 0x40 0x43), body len,
  // tag 1 len 4 (seq=1 LE), tag 2 len 4 (0xffffffff), tag 3 len 10 ("text/plain").
  assert.equal(req[0], 0x02);
  assert.equal(req[1], 0x40);
  assert.equal(req[2], 0x43);
  assert.equal(req[3], 24);
  assert.deepEqual(Array.from(req.subarray(4, 16)), [1, 4, 1, 0, 0, 0, 2, 4, 255, 255, 255, 255]);
  assert.deepEqual(Array.from(req.subarray(16, 18)), [3, 10]);
  assert.equal(new TextDecoder().decode(req.subarray(18)), "text/plain");

  const hdr = encodeClipFetchHdr({ status: CLIP_FETCH_OK, totalSize: 5 });
  // MSG_CLIP_FETCH_HDR (0x40 0x44), body len 13, tag 1 len 1 (0), tag 2 len 8 (5 LE).
  assert.deepEqual(Array.from(hdr), [0x40, 0x44, 13, 1, 1, 0, 2, 8, 5, 0, 0, 0, 0, 0, 0, 0]);
});

test("runClipFetch and serveClipFetch round-trip UTF-8 text and decline stale/oversized", async () => {
  const wire = pair();
  const payload = new TextEncoder().encode("hello clipboard 📋");
  wire.onInbound((s) => {
    void serveClipFetch(s, (req) => {
      if (req.seq === 7 && req.mime === WIRE_TEXT_MIME) return { status: CLIP_FETCH_OK, bytes: payload };
      if (req.seq === 9) return { status: CLIP_FETCH_OK, bytes: new Uint8Array(2048).fill(0x61) };
      return { status: CLIP_FETCH_STALE };
    });
  });

  const ok = await runClipFetch(wire.open(), 7, WIRE_TEXT_MIME, 1024);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(new TextDecoder().decode(ok.bytes), "hello clipboard 📋");

  const stale = await runClipFetch(wire.open(), 6, WIRE_TEXT_MIME, 1024);
  assert.deepEqual(stale, { ok: false, status: CLIP_FETCH_STALE });

  const big = await runClipFetch(wire.open(), 9, WIRE_TEXT_MIME, 1024);
  assert.deepEqual(big, { ok: false, status: CLIP_FETCH_DENIED, tooLarge: true });
});
