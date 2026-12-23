import assert from "node:assert/strict";
import { test } from "node:test";
import type { LibraryEntry } from "@punktfunk/stream";
import { CoverReads, READS_AT_ONCE } from "./cover-reads.ts";

const entry = (id: number) => ({ id: String(id), title: `Game ${id}` }) as LibraryEntry;

/** A host whose reads end when the test says so. */
function host() {
  const started: string[] = [];
  const open = new Map<string, () => void>();
  const reads = new CoverReads(({ id }) => {
    if (started.includes(id)) return null;
    started.push(id);
    return new Promise<void>((done) => open.set(id, done));
  });
  const finish = async (id: number) => {
    open.get(String(id))!();
    await new Promise((r) => setImmediate(r));
  };
  return { started, reads, finish };
}

test("a few covers are read at once, and the next starts when one ends", async () => {
  const { started, reads, finish } = host();
  for (let i = 0; i < 20; i++) reads.want(entry(i));
  assert.equal(started.length, READS_AT_ONCE);
  await finish(0);
  assert.equal(started.length, READS_AT_ONCE + 1);
});

test("a tile that left before its read started is not read", async () => {
  const { started, reads, finish } = host();
  const passed = Array.from({ length: 100 }, (_, i) => reads.want(entry(i)));
  for (const leave of passed) leave();
  reads.want(entry(300));
  for (let i = 0; i < READS_AT_ONCE; i++) await finish(i);
  assert.deepEqual(started, ["0", "1", "2", "3", "4", "5", "300"]);
});

test("two tiles of one title share its read, and one leaving keeps the other's", async () => {
  const { started, reads, finish } = host();
  for (let i = 0; i < READS_AT_ONCE; i++) reads.want(entry(i));
  const leave = reads.want(entry(9));
  reads.want(entry(9));
  leave();
  await finish(0);
  await finish(1);
  assert.equal(started.filter((id) => id === "9").length, 1);
});

test("a cover the host could not give yet is read once it can", async () => {
  const started: string[] = [];
  let connected = false;
  const reads = new CoverReads(({ id }) => {
    if (!connected || started.includes(id)) return null;
    started.push(id);
    return Promise.resolve();
  });
  reads.want(entry(1));
  assert.deepEqual(started, []);
  connected = true;
  reads.next();
  assert.deepEqual(started, ["1"]);
});
