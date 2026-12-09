// The device key is read once per slot, however many callers ask while it loads.

import { test } from "node:test";
import assert from "node:assert/strict";

type Pair = { publicKey: string; privateKey: string };
interface Cred {
  keys: Record<string, Pair>;
  loading: Record<string, Promise<Pair>>;
  load(slot: string): Promise<Pair>;
  read(slot: string): Promise<Pair>;
}

// Emscripten runs the library's functions with `pfCred` in scope; the test supplies it.
const library: Record<string, unknown> = {};
Object.assign(globalThis, {
  LibraryManager: { library },
  mergeInto: (into: Record<string, unknown>, add: Record<string, unknown>) => Object.assign(into, add),
});
// A script, not a module: the specifier is not a literal so that tsc does not look for exports.
const glue = "./pf-glue.ts";
await import(glue);
const cred = library["$pfCred"] as Cred;
Object.assign(globalThis, { pfCred: cred });

function deferred() {
  let resolve!: (pair: Pair) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<Pair>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

/** `read` stubbed to hand out one deferred per call. */
function stubbed() {
  const reads: Array<{ slot: string } & ReturnType<typeof deferred>> = [];
  cred.keys = {};
  cred.loading = {};
  cred.read = (slot) => {
    const d = deferred();
    reads.push({ slot, ...d });
    return d.promise;
  };
  return reads;
}

test("loads of one slot while it reads share one read and one key", async () => {
  const reads = stubbed();
  const a = cred.load("device");
  const b = cred.load("device");
  assert.equal(reads.length, 1);
  const pair = { publicKey: "p", privateKey: "k" };
  cred.keys["device"] = pair; // `read` records the pair once it is stored
  reads[0]!.resolve(pair);
  assert.equal(await a, pair);
  assert.equal(await b, pair);
  assert.deepEqual(cred.loading, {});
  assert.equal(await cred.load("device"), pair);
  assert.equal(reads.length, 1);
});

test("slots load independently", () => {
  const reads = stubbed();
  void cred.load("device");
  void cred.load("device-v2");
  assert.deepEqual(
    reads.map((r) => r.slot),
    ["device", "device-v2"],
  );
});

test("a read that fails frees its slot for the next load", async () => {
  const reads = stubbed();
  const first = cred.load("device");
  reads[0]!.reject(new Error("storage unavailable"));
  await assert.rejects(first, /storage unavailable/);
  const retry = cred.load("device");
  assert.equal(reads.length, 2);
  const pair = { publicKey: "p", privateKey: "k" };
  reads[1]!.resolve(pair);
  assert.equal(await retry, pair);
});
