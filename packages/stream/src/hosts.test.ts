// The browser's host list: a host the page's server lists can be named before it is reached.

import { test } from "node:test";
import assert from "node:assert/strict";

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
} as Storage;
const { hosts } = await import("./pf-connect.ts");

test("a host never connected to can still be renamed", () => {
  store.clear();
  const origin = "https://pf.example/h/desk";
  hosts.rename(origin, "  Desk  ");
  assert.equal(hosts.list().find((h) => h.origin === origin)?.label, "Desk");
  hosts.rename(origin, "");
  assert.equal(hosts.list().find((h) => h.origin === origin)?.label, undefined);
});

test("unpairing drops the host's pins and this browser's key choice, and keeps its name", () => {
  store.clear();
  const origin = "https://192.168.1.25:47990";
  const keys = { browser: "aa".repeat(32), mldsa: "bb".repeat(32) };
  hosts.remember(origin, { fingerprint: "cc".repeat(32), label: "Desk", next: keys });
  assert.deepEqual(hosts.pin(origin), { fingerprint: "cc".repeat(32), next: keys, keys: undefined });
  // `undefined` clears a field: a live session moves the pending keys to confirmed.
  hosts.remember(origin, { keys, next: undefined, deviceKey: "v2", deviceName: "dd".repeat(32) });
  assert.deepEqual(hosts.pin(origin), { fingerprint: "cc".repeat(32), next: undefined, keys });

  hosts.unpair(origin);
  assert.equal(hosts.pin(origin), null);
  const { label, deviceKey, deviceName, next, keys: kept } = hosts.all()[origin]!;
  assert.deepEqual({ label, deviceKey, deviceName, next, kept }, { label: "Desk", deviceKey: undefined, deviceName: undefined, next: undefined, kept: undefined });
});
