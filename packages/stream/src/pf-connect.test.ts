// The browser's half of the attestation check, against bytes a real host produced.
//
// This is the one place the two languages have to agree byte for byte, and the failure mode if
// they do not is silent: a paired browser that refuses every host, or worse, one that accepts a
// signature it should not. `npm test` runs it, no dependencies.
//
// Imported as `.ts`, not `.js`: node runs this file by stripping types, so the specifier has
// to name a file that exists on disk. Nothing is built to run the tests.
// The vectors came from `webtransport::attest` on freshly minted host identities: one from a host
// before 0.49, one from a 0.49 host with its browser key and ML-DSA-87 identity. They are public
// certificates and signatures over a fixed hash — nothing secret, and nothing that authorises
// anything.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { english, useEnglish } from "./words.testing.ts";
import { verify, hostFingerprint, pairedPin, reach, reachWhy, type HostKeys, type Plane } from "./pf-connect.ts";

useEnglish();

/** A 0.49 host's plane, every field set. The server's proof tests read the same file. */
const LATER = {
  port: 9778,
  expires_at: 4102444800,
  allow_pooling: false,
  ...JSON.parse(readFileSync(new URL("./plane-attestation-vectors.json", import.meta.url), "utf8")),
} as Required<Plane>;

// A full `Plane` from a host before 0.49, as the route publishes one; the two attestation fields
// are the ones under test.
const VECTOR: Plane & { cert_hash_sig: string; host_cert_der: string } = {
  port: 9778,
  expires_at: 4102444800,
  allow_pooling: false,
  cert_hash_sha256: "3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f",
  cert_hash_sig:
    "30450220363b8bd78823a5b83ce942385c0d2a129aaea5d5d551252e09ee76355efa47d0022100f22d19aeef15ba9fe8b1b270cf8e217e298cfb7eb95e4c7f059070db7dfffa4e",
  host_cert_der:
    "MIIBajCCARCgAwIBAgIUBHNzKP9D1XbUY4sWH3W71dYNpI0wCgYIKoZIzj0EAwIwFDESMBAGA1UEAwwJcHVua3RmdW5rMB4XDTIwMDEwMTAwMDAwMFoXDTQwMDEwMTAwMDAwMFowFDESMBAGA1UEAwwJcHVua3RmdW5rMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAERDhsbozwd9pED0lmfGpj4T0BDZCJD0alv3xEUWcy11JDOzNquH2WhXdEKpgyIKH0iC+q6f4eRqTBSpsadKEHJ6NAMD4wPAYDVR0RBDUwM4IOcHVua3RmdW5rLWhvc3SCCWxvY2FsaG9zdIcEfwAAAYcQAAAAAAAAAAAAAAAAAAAAATAKBggqhkjOPQQDAgNIADBFAiEAxMl/ycm/SSIIUG7GXQ9luBSgzhfbXScsyDYPYmGyLjsCIEWoxZX9UipHzlkMbyCE3AeHjtye8mx7twJCef4Eg3NO",
};

test("a real host's attestation verifies", async () => {
  const fp = await hostFingerprint(VECTOR);
  assert.ok(fp, "the vector carries a certificate");
  assert.equal(fp.length, 64, "a SHA-256 in hex");
  assert.equal(await verify(VECTOR, { fingerprint: fp }), undefined, "no later keys to pin");
});

test("a host that is not the one paired with is refused", async () => {
  await assert.rejects(
    () => verify(VECTOR, { fingerprint: "0".repeat(64) }),
    /isn't the host this browser paired with/i,
  );
});

test("the signature must be over this hash, by this key", async () => {
  const fp = (await hostFingerprint(VECTOR))!;

  // A different hash: the certificate is still ours, the signature no longer names it.
  await assert.rejects(
    () => verify({ ...VECTOR, cert_hash_sha256: "ab".repeat(32) }, { fingerprint: fp }),
    /doesn't match its identity/i,
  );

  // A bent signature. `atob`-clean, structurally valid, wrong.
  const bent = VECTOR.cert_hash_sig.slice(0, -2) + (VECTOR.cert_hash_sig.endsWith("00") ? "01" : "00");
  await assert.rejects(() => verify({ ...VECTOR, cert_hash_sig: bent }, { fingerprint: fp }), /verify|signature/);
});

test("an unattested host cannot be dialled by a paired browser", async () => {
  const fp = (await hostFingerprint(VECTOR))!;
  const { cert_hash_sig: _sig, host_cert_der: _der, ...unattested } = VECTOR;
  await assert.rejects(
    () => verify(unattested, { fingerprint: fp }),
    /doesn't prove its identity/i,
  );
});

/** One hex character changed: still well formed, no longer the signature. */
const bend = (hex: string): string => hex.slice(0, -2) + (hex.endsWith("00") ? "01" : "00");

/** The 0.49 plane's identity, and the later keys its rollover statement names. */
const laterPin = async (): Promise<{ fingerprint: string; named: HostKeys }> => {
  const named = await pairedPin(LATER);
  assert.ok(named?.fingerprint && named.keys, "the vector's later keys hold");
  return { fingerprint: named.fingerprint, named: named.keys };
};

/** Run `body` as a browser whose WebCrypto has no ML-DSA-87. */
const withoutMlDsa = async (body: () => Promise<void>): Promise<void> => {
  const subtle = crypto.subtle;
  const real = subtle.importKey.bind(subtle);
  Object.defineProperty(subtle, "importKey", {
    configurable: true,
    value: (...args: Parameters<SubtleCrypto["importKey"]>) =>
      (args[2] as Algorithm).name === "ML-DSA-87"
        ? Promise.reject(new DOMException("ML-DSA-87", "NotSupportedError"))
        : real(...args),
  });
  try {
    await body();
  } finally {
    Reflect.deleteProperty(subtle, "importKey");
  }
};

test("a paired browser learns a 0.49 host's later keys from the identity it pinned", async () => {
  const { fingerprint, named } = await laterPin();
  assert.equal(named.browser.length, 64);
  assert.deepEqual(await verify(LATER, { fingerprint }), named);

  // The rollover statement is the P-256 identity's own: another signature in its place fails.
  for (const [a, b] of [["rollover_sig", "cert_hash_sig"], ["browser_sig", "rollover_sig"]] as const) {
    await assert.rejects(() => verify({ ...LATER, [a]: LATER[b], [b]: LATER[a] }, { fingerprint }), /doesn't match its identity/i);
  }
  await assert.rejects(() => verify({ ...LATER, mldsa_sig: bend(LATER.mldsa_sig) }, { fingerprint }), /doesn't match its identity/i);
});

test("pending later keys vouch alone, and the P-256 identity still vouches beside them", async () => {
  const { fingerprint, named } = await laterPin();
  const { cert_hash_sig: _sig, host_cert_der: _der, ...withoutIdentity } = LATER;
  assert.deepEqual(await verify(withoutIdentity, { fingerprint, next: named }), named);
  await assert.rejects(() => verify(withoutIdentity, { fingerprint }), /doesn't prove its identity/i);

  // Other pending keys: the identity vouches, and its statement names the plane's.
  const other = { browser: "00".repeat(32), mldsa: named.mldsa };
  assert.deepEqual(await verify(LATER, { fingerprint, next: other }), named);
});

test("confirmed later keys alone vouch: the P-256 identity is no longer enough", async () => {
  const { fingerprint, named } = await laterPin();
  assert.deepEqual(await verify(LATER, { fingerprint, keys: named }), named);

  const { browser_sig: _a, browser_cert_der: _b, mldsa_sig: _c, mldsa_cert_der: _d, rollover_sig: _e, ...identityOnly } = LATER;
  await assert.rejects(() => verify(identityOnly, { fingerprint, keys: named }), /doesn't prove its identity/i);
  const other = { browser: named.browser, mldsa: "00".repeat(32) };
  await assert.rejects(() => verify(LATER, { fingerprint, keys: other }), /isn't the host this browser paired with/i);
  await assert.rejects(() => verify({ ...LATER, cert_hash_sha256: "ab".repeat(32) }, { fingerprint, keys: named }), /doesn't match its identity/i);
});

test("without ML-DSA-87 in WebCrypto, the P-384 browser key's signature is the one checked", async () => {
  const { fingerprint, named } = await laterPin();
  await withoutMlDsa(async () => {
    assert.deepEqual(await verify(LATER, { fingerprint, keys: named }), named);
    await assert.rejects(() => verify({ ...LATER, browser_sig: bend(LATER.browser_sig) }, { fingerprint, keys: named }), /doesn't match its identity/i);
  });
  // With it, the ML-DSA-87 signature is checked in its place.
  assert.deepEqual(await verify({ ...LATER, browser_sig: bend(LATER.browser_sig) }, { fingerprint, keys: named }), named);
});

test("pairing pins an identity that signs, and its later keys only when they hold", async () => {
  const { fingerprint, named } = await laterPin();
  assert.deepEqual(await pairedPin(LATER), { fingerprint, keys: named, next: undefined });
  assert.deepEqual(await pairedPin({ ...LATER, rollover_sig: LATER.cert_hash_sig }), { fingerprint });
  assert.deepEqual(await pairedPin(VECTOR), { fingerprint: await hostFingerprint(VECTOR) });
  await assert.rejects(() => pairedPin({ ...VECTOR, cert_hash_sig: bend(VECTOR.cert_hash_sig) }), /signature/);
  const { cert_hash_sig: _sig, host_cert_der: _der, ...unattested } = VECTOR;
  await assert.rejects(() => pairedPin(unattested), /doesn't prove its identity/i);
});

test("a host paired at one address keeps its pairing at another, once its pin vouches there", async () => {
  const { hosts } = await import("./pf-connect.ts");
  const kept = new Map<string, string>();
  const real = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  } as Storage;
  try {
    const { fingerprint, named } = await laterPin();
    hosts.remember("https://192.168.1.25:47990", { fingerprint, keys: named, deviceKey: "v2", label: "Desk" });
    const vpn = "https://100.64.0.7:47990";
    assert.deepEqual(await hosts.pairedElsewhere(vpn, LATER), {
      fingerprint,
      next: undefined,
      keys: named,
      deviceKey: "v2",
      deviceName: undefined,
    });
    // The pairing's own origin is not "elsewhere", and a host this browser never paired has none.
    assert.equal(await hosts.pairedElsewhere("https://192.168.1.25:47990", LATER), null);
    assert.equal(await hosts.pairedElsewhere(vpn, VECTOR), null);
    // The certificate alone proves nothing: its signatures must cover this plane's own hash.
    const other = { ...LATER, cert_hash_sha256: bend(LATER.cert_hash_sha256) };
    assert.equal(await hosts.pairedElsewhere(vpn, other), null);
  } finally {
    globalThis.localStorage = real;
  }
});

test("originOf takes https anywhere and http only on loopback", async () => {
  const { originOf } = await import("./pf-connect.ts");
  assert.equal(originOf("192.168.1.25"), "https://192.168.1.25:47990");
  assert.equal(originOf("http://localhost:5173"), "http://localhost:5173");
  assert.equal(originOf("http://127.0.0.1:5173"), "http://127.0.0.1:5173");
  assert.throws(() => originOf("http://192.168.1.25:47990"), /https/);
});

test("a gateway that cannot reach the host reads as unreachable, not a certificate", async () => {
  const real = globalThis.fetch;
  try {
    for (const [status, want] of [[502, "unreachable"], [504, "unreachable"], [200, "ok"], [404, "blocked"]] as const) {
      globalThis.fetch = async () => new Response(null, { status });
      assert.equal(await reach("https://pf.lan/h/desk"), want, `status ${status}`);
    }
  } finally {
    globalThis.fetch = real;
  }
});

test("the page's own server is never a certificate to accept", async () => {
  const real = globalThis.fetch;
  Object.assign(globalThis, { location: { href: "https://page.example/" } });
  const own = "https://page.example/a/203.0.113.5:47990";
  const plain = { "content-type": "text/plain; charset=utf-8" };
  try {
    const said = "Add a host by its IP address on this network, like 192.168.1.25.";
    globalThis.fetch = async () => new Response(said, { status: 400, headers: plain });
    assert.deepEqual(await reachWhy(own), { reach: "unreachable", said });
    globalThis.fetch = async () => new Response(null, { status: 403 });
    assert.deepEqual(await reachWhy(own), { reach: "unreachable" });
    globalThis.fetch = async () => Promise.reject(new TypeError("Failed to fetch"));
    assert.deepEqual(await reachWhy(own), { reach: "unreachable" }, "a server that is down");
    // A sentence the server names is the page's message; the English is for a page without it.
    const coded = { ...plain, "x-punktfunk-message": "browser_server_own_address" };
    globalThis.fetch = async () => new Response("the server's English", { status: 400, headers: coded });
    const ownAddress = english("browser_server_own_address");
    assert.deepEqual(await reachWhy(own), { reach: "unreachable", said: ownAddress });
    // A host the page reaches directly is unchanged: a fast failure is its certificate.
    assert.equal(await reach("https://192.168.1.25:47990"), "blocked");
    globalThis.fetch = async () => new Response(said, { status: 400, headers: plain });
    assert.equal(await reach("https://192.168.1.25:47990"), "blocked");
  } finally {
    globalThis.fetch = real;
    Reflect.deleteProperty(globalThis, "location");
  }
});
