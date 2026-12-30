import { test } from "node:test";
import assert from "node:assert/strict";
import type { Transfer } from "../emscripten.ts";
import { BiMux } from "./bi.ts";
import { BI_FIN, BI_RESET, decode, encode, type Frame, TAG } from "./frame.ts";

async function readAll(readable: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(r.value);
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

test("TAG.BI frames round-trip with stream id, flags, and bytes", () => {
  const raw = encode({ tag: TAG.BI, id: 42, flags: BI_FIN, bytes: new Uint8Array([1, 2, 3]) });
  assert.deepEqual(Array.from(raw), [7, 0, 0, 0, 42, 1, 1, 2, 3]);
  const decoded = decode(raw);
  assert.deepEqual(decoded, { tag: TAG.BI, id: 42, flags: BI_FIN, bytes: new Uint8Array([1, 2, 3]) });
  assert.equal(decode(new Uint8Array([7, 0, 0, 0])), null);
});

test("BiMux carries browser-opened and host-opened streams with chunking and FIN", async () => {
  const sent: Frame[] = [];
  const inbound: Transfer[] = [];
  const mux = new BiMux(
    (f) => sent.push(f),
    (s) => inbound.push(s),
  );

  // Browser opens stream 0, writes 70 KiB (splits into 64 KiB + 6 KiB + FIN).
  const out = mux.open();
  const big = new Uint8Array(70 * 1024).fill(0xab);
  const w = out.writable.getWriter();
  await w.write(big);
  await w.close();
  assert.equal(sent.length, 3);
  assert.equal(sent[0]!.tag, TAG.BI);
  if (sent[0]!.tag === TAG.BI && sent[1]!.tag === TAG.BI && sent[2]!.tag === TAG.BI) {
    assert.equal(sent[0]!.id, 0);
    assert.equal(sent[0]!.bytes.length, 64 * 1024);
    assert.equal(sent[1]!.bytes.length, 6 * 1024);
    assert.equal(sent[2]!.flags, BI_FIN);
  }

  // Host replies on stream 0.
  mux.receive(0, 0, new TextEncoder().encode("hel"));
  mux.receive(0, BI_FIN, new TextEncoder().encode("lo"));
  assert.equal(new TextDecoder().decode(await readAll(out.readable)), "hello");

  // Host opens odd stream 1; browser reads and replies.
  mux.receive(1, BI_FIN, new TextEncoder().encode("ask"));
  assert.equal(inbound.length, 1);
  assert.equal(new TextDecoder().decode(await readAll(inbound[0]!.readable)), "ask");
  const rw = inbound[0]!.writable.getWriter();
  await rw.write(new TextEncoder().encode("ans"));
  await rw.close();
  const replyFrames = sent.filter((f) => f.tag === TAG.BI && f.id === 1);
  assert.equal(replyFrames.length, 2);
});

test("BiMux surfaces BI_RESET as a read error and ignores unknown even ids", async () => {
  const inbound: Transfer[] = [];
  const mux = new BiMux(
    () => {},
    (s) => inbound.push(s),
  );
  // Unknown even id (browser-side parity) must not open an inbound stream.
  mux.receive(2, BI_FIN, new Uint8Array([1]));
  assert.equal(inbound.length, 0);

  const out = mux.open();
  mux.receive(0, BI_RESET, new Uint8Array(0));
  await assert.rejects(() => readAll(out.readable), /stream reset/);
});
