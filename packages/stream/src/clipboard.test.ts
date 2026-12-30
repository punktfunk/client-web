// The shared clipboard between a fake browser and a fake host. The frames' bytes are
// `rust/clipboard.rs`'s, tested there; here three made-up ones stand in for them.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { ClipboardPipe } from "./clipboard.ts";
import type { Carrier, PunktfunkModule, Transfer } from "./emscripten.ts";

const [TEXT, HTML] = [0, 1];
const bytes = (text: string) => new TextEncoder().encode(text);
const settle = (ms = 5) => new Promise((done) => setTimeout(done, ms));

let page: EventTarget;
let focused: boolean;
/** What the device's clipboard holds, and whether the browser lets the page write it. */
let device: Record<string, Blob>;
let allowed: boolean;
/** Offers and switches the host heard, in order. */
let heard: string[];
/** The host's clipboard by format, and how it answers a fetch. */
let host: Map<number, string>;
let cut: number;
let pipe: ClipboardPipe;
let mod: PunktfunkModule;

/** An open stream, seen from both ends. */
function wire(): [near: Transfer, far: Transfer] {
  const [up, down] = [new TransformStream<Uint8Array>(), new TransformStream<Uint8Array>()];
  return [
    { readable: down.readable, writable: up.writable },
    { readable: up.readable, writable: down.writable },
  ];
}

beforeEach(() => {
  page = new EventTarget();
  focused = allowed = true;
  device = {};
  heard = [];
  host = new Map();
  cut = 0;
  const memory = new Uint8Array(4096);
  const put = (at: number, ...b: number[]) => (memory.set(b, at), b.length);
  mod = {
    HEAPU8: memory,
    _malloc: () => 1024,
    _free: () => {},
    _pf_clip_enable: (on: number) => heard.push(on ? "on" : "off"),
    _pf_clip_offer: (seq: number, mask: number) => heard.push(`offer ${seq} ${mask}`),
    _pf_clip_ask: (seq: number, kind: number, out: number) => put(out, seq, kind),
    _pf_clip_answer: (size: number, out: number) => put(out, size < 0 ? 0 : 1, Math.max(size, 0)),
    _pf_clip_head: (ptr: number, len: number, _ask: number, out: number) => {
      if (len < 2) return 0;
      const [a, b] = [memory[ptr]!, memory[ptr + 1]!];
      new DataView(memory.buffer).setUint32(out, a, true);
      new DataView(memory.buffer).setUint32(out + 4, b, true);
      return 2;
    },
  } as unknown as PunktfunkModule;
  const carrier = {
    openTransfer: async () => {
      const [near, far] = wire();
      void (async () => {
        const { value } = await far.readable.getReader().read();
        const body = bytes(host.get(value![1]!) ?? "");
        const w = far.writable.getWriter();
        // A byte at a time: a head arrives in any chunks.
        for (const b of [1, body.length, ...body.subarray(0, body.length - cut)]) await w.write(new Uint8Array([b]));
        await w.close();
      })();
      return near;
    },
  } as unknown as Carrier;
  Object.assign(globalThis, {
    addEventListener: page.addEventListener.bind(page),
    document: { hasFocus: () => focused },
    ClipboardItem: class {
      constructor(readonly data: Record<string, Blob>) {}
    },
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: async ([item]: Array<{ data: Record<string, Blob> }>) => {
        if (!allowed) throw new DOMException("no gesture", "NotAllowedError");
        device = item!.data;
      },
      read: async () => [{ types: Object.keys(device), getType: async (t: string) => device[t] }],
    },
  });
  pipe = new ClipboardPipe(mod, carrier);
});
afterEach(() => pipe.close());

/** The browser's own paste of what the device holds. */
async function browserPaste(): Promise<void> {
  const text = await device["text/plain"]?.text();
  const e = Object.assign(new Event("paste", { cancelable: true }), {
    clipboardData: { getData: (t: string) => (t === "text/plain" ? (text ?? "") : ""), files: [] },
  });
  page.dispatchEvent(e);
}

/** Copy on the host, and let the page hear of it. */
async function copyOnHost(seq: number, copy: Array<[number, string]>): Promise<void> {
  host = new Map(copy);
  mod.__pfOnClipOffer!(seq, copy.reduce((mask, [kind]) => mask | (1 << kind), 0));
  await settle();
}

test("a copy on the host lands on the device in every format", async () => {
  await copyOnHost(1, [[TEXT, "hello"], [HTML, "<b>hello</b>"]]);
  assert.equal(await device["text/plain"]!.text(), "hello");
  assert.equal(await device["text/html"]!.text(), "<b>hello</b>");
  assert.equal(pipe.paste("event"), null, "both sides hold it: the key goes at once");
});

test("a copy that broke off is not placed", async (t) => {
  t.mock.method(console, "warn", () => {});
  cut = 2;
  await copyOnHost(1, [[TEXT, "hello"]]);
  assert.deepEqual(device, {});
});

test("a refused copy waits for the next key, and a copy made elsewhere outlives it", async () => {
  allowed = false;
  await copyOnHost(1, [[TEXT, "first"]]);
  assert.deepEqual(device, {});
  allowed = true;
  page.dispatchEvent(new Event("keydown"));
  await settle();
  assert.equal(await device["text/plain"]!.text(), "first");

  allowed = false;
  await copyOnHost(2, [[TEXT, "second"]]);
  page.dispatchEvent(new Event("blur"));
  device = { "text/plain": new Blob(["from another app"]) };
  allowed = true;
  page.dispatchEvent(new Event("keydown"));
  await settle();
  assert.equal(await device["text/plain"]!.text(), "from another app");
});

test("a paste offers what the device holds, once, and the host reads it", async () => {
  device = { "text/plain": new Blob(["mine"]) };
  const pasted = pipe.paste("event");
  await browserPaste();
  await pasted;
  assert.deepEqual(heard, ["on", "offer 1 1"]);
  assert.equal(pipe.paste("event"), null);

  const fetched = async (seq: number, kind: number) => {
    const [near, far] = wire();
    void pipe.serve(far);
    await near.writable.getWriter().write(new Uint8Array([seq, kind]));
    return new Uint8Array(await new Response(near.readable).arrayBuffer());
  };
  assert.deepEqual(await fetched(1, TEXT), new Uint8Array([1, 4, ...bytes("mine")]));
  assert.deepEqual(await fetched(1, HTML), new Uint8Array([0, 0]), "a format it never offered");
  assert.deepEqual(await fetched(9, TEXT), new Uint8Array([0, 0]), "another copy");
});

test("a paste after a look at another app offers only a new copy", async () => {
  await copyOnHost(1, [[TEXT, "a\r\nb"]]);
  for (const [holds, want] of [["a\nb", ["on"]], ["new", ["on", "offer 1 1"]]] as const) {
    page.dispatchEvent(new Event("blur"));
    device = { "text/plain": new Blob([holds]) };
    await pipe.paste("read");
    assert.deepEqual(heard, want);
  }
});

test("a browser that sends no paste event holds the key only briefly", async () => {
  await pipe.paste("event");
  assert.deepEqual(heard, ["on"]);
});
