import assert from "node:assert/strict";
import { test } from "node:test";
import type { Transfer } from "../emscripten.ts";
import { BI_CHUNK, BI_WINDOW, BiMux } from "./bi.ts";
import { BI_FIN, BI_MORE, BI_RESET, decode, encode, type Frame, TAG } from "./frame.ts";

type Bi = Extract<Frame, { tag: typeof TAG.BI }>;

const none = new Uint8Array(0);
const text = (s: string) => new TextEncoder().encode(s);
const settled = () => new Promise((done) => setTimeout(done, 5));

async function readAll(stream: Transfer): Promise<string> {
  return new Response(stream.readable as ReadableStream<Uint8Array<ArrayBuffer>>).text();
}

/** A page's streams, what they sent, and the ones the host opened. */
function page() {
  const sent: Bi[] = [];
  const inbound: Transfer[] = [];
  const mux = new BiMux((f) => sent.push(f as Bi), (s) => inbound.push(s));
  return { mux, sent, inbound };
}

test("a two-way stream's frame round-trips with its id, flags and bytes", () => {
  const raw = encode({ tag: TAG.BI, id: 42, flags: BI_FIN, bytes: new Uint8Array([1, 2, 3]) });
  assert.deepEqual([...raw], [7, 0, 0, 0, 42, 1, 1, 2, 3]);
  assert.deepEqual(decode(raw), { tag: TAG.BI, id: 42, flags: BI_FIN, bytes: new Uint8Array([1, 2, 3]) });
  assert.equal(decode(new Uint8Array([7, 0, 0, 0])), null);
});

test("the page's streams have even ids and the host's odd ones, and both cross whole", async () => {
  const { mux, sent, inbound } = page();
  const own = mux.open();
  const w = own.writable.getWriter();
  await w.write(text("ask"));
  await w.close();
  mux.receive(0, 0, text("hel"));
  mux.receive(0, BI_FIN, text("lo"));
  assert.equal(await readAll(own), "hello");

  mux.receive(1, BI_FIN, text("paste"));
  assert.equal(await readAll(inbound[0]!), "paste");
  assert.deepEqual(sent.map((f) => [f.id, f.flags]), [[0, 0], [0, BI_FIN], [0, BI_MORE], [0, BI_MORE], [1, BI_MORE]]);
});

test("no more than the window is under way, and a picture still crosses whole", async () => {
  const { mux, sent } = page();
  const w = mux.open().writable.getWriter();
  const picture = Uint8Array.from({ length: BI_CHUNK * 20 + 7 }, (_, i) => i >> 10);
  const written = w.write(picture).then(() => w.close());
  await settled();
  assert.equal(sent.length, BI_WINDOW);
  for (let acked = 0; acked < 21; acked++) {
    mux.receive(0, BI_MORE, none);
    await settled();
    assert.ok(sent.filter((f) => f.bytes.length).length <= BI_WINDOW + acked + 1);
  }
  await written;
  assert.deepEqual(Buffer.concat(sent.map((f) => f.bytes)), Buffer.from(picture));
  assert.equal(sent.at(-1)!.flags, BI_FIN);
});

test("a stream given up fails both ways, and a frame that trails it opens nothing", async () => {
  const { mux, sent, inbound } = page();
  const own = mux.open();
  const stuck = own.writable.getWriter().write(new Uint8Array(BI_CHUNK * (BI_WINDOW + 1)));
  await settled();
  mux.receive(0, BI_RESET, none);
  await assert.rejects(readAll(own));
  await stuck.catch(() => {});

  mux.receive(1, 0, text("ask"));
  await inbound[0]!.readable.cancel();
  assert.equal(sent.at(-1)!.flags, BI_RESET);
  mux.receive(1, 0, text("late"));
  assert.equal(inbound.length, 1);

  const last = mux.open();
  mux.closeAll();
  await assert.rejects(readAll(last), /session closed/);
});
