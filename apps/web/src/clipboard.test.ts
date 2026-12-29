import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClipboardLink, ClipFetchReq, ClipFetchResult, ClipServeAnswer } from "@punktfunk/stream";
import {
  CLIP_FETCH_OK,
  CLIP_FETCH_STALE,
  CLIP_FETCH_UNAVAILABLE,
  CLIP_POLICY_TEXT,
  CLIP_REASON_BACKEND_UNAVAILABLE,
  CLIP_REASON_NOT_PERMITTED,
  CLIP_REASON_OK,
  CLIP_REASON_POLICY_DISABLED,
  ClipboardSession,
  MAX_CLIPBOARD_BYTES,
  WIRE_TEXT_MIME,
  type BrowserClipboard,
} from "./clipboard.ts";

function fakeLink(supported = true) {
  let stateFn: ((enabled: boolean, policy: number, reason: number) => void) | null = null;
  let offerFn: ((seq: number, mimes: string[]) => void) | null = null;
  let fetchHandler: ((req: ClipFetchReq) => ClipServeAnswer) | null = null;
  const controls: boolean[] = [];
  const offers: Array<{ seq: number; mimes: readonly string[] }> = [];
  const remoteData = new Map<number, string>();

  const link: ClipboardLink = {
    supported,
    setEnabled(on) {
      controls.push(on);
    },
    offer(seq, mimes) {
      offers.push({ seq, mimes });
    },
    async fetch(seq, mime, maxBytes): Promise<ClipFetchResult> {
      const text = remoteData.get(seq);
      if (text === undefined || mime !== WIRE_TEXT_MIME) return { ok: false, status: CLIP_FETCH_STALE };
      const bytes = new TextEncoder().encode(text);
      if (bytes.byteLength > maxBytes) return { ok: false, status: 3, tooLarge: true };
      return { ok: true, bytes };
    },
    onState(fn) {
      stateFn = fn;
      return () => {
        if (stateFn === fn) stateFn = null;
      };
    },
    onOffer(fn) {
      offerFn = fn;
      return () => {
        if (offerFn === fn) offerFn = null;
      };
    },
    setFetchHandler(fn) {
      fetchHandler = fn;
    },
  };

  return {
    link,
    controls,
    offers,
    remoteData,
    emitState: (enabled: boolean, reason = CLIP_REASON_OK, policy = CLIP_POLICY_TEXT) => stateFn?.(enabled, policy, reason),
    emitOffer: (seq: number, mimes: string[]) => offerFn?.(seq, mimes),
    hostPaste: (seq: number, mime = WIRE_TEXT_MIME) =>
      fetchHandler ? fetchHandler({ seq, fileIndex: 0xffff_ffff, mime }) : { status: CLIP_FETCH_UNAVAILABLE },
  };
}

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

test("host ClipOffer fetches text over bi-stream and writes to browser clipboard", async () => {
  const { link, controls, remoteData, emitState, emitOffer } = fakeLink();
  const written: string[] = [];
  const pending: string[] = [];
  const browser: BrowserClipboard = {
    readText: async () => "",
    writeText: async (t) => {
      written.push(t);
    },
    isVisible: () => true,
  };
  const session = new ClipboardSession(link, browser, { onChange() {}, onPendingCopy: (t) => pending.push(t) }, true);
  session.start();
  assert.deepEqual(controls, [true]);
  emitState(true);

  remoteData.set(4, "copied on host");
  emitOffer(4, [WIRE_TEXT_MIME]);
  await flush();

  assert.deepEqual(written, ["copied on host"]);
  assert.equal(session.hostText, "copied on host");
  assert.deepEqual(pending, []);
  session.stop();
});

test("blocked browser writeText queues one-click pendingCopy and clears on copyToBrowser", async () => {
  const { link, remoteData, emitState, emitOffer } = fakeLink();
  let allowWrite = false;
  const written: string[] = [];
  const pending: string[] = [];
  const browser: BrowserClipboard = {
    writeText: async (t) => {
      if (!allowWrite) throw new Error("NotAllowedError");
      written.push(t);
    },
    isVisible: () => true,
  };
  const session = new ClipboardSession(link, browser, { onChange() {}, onPendingCopy: (t) => pending.push(t) }, true);
  session.start();
  emitState(true);

  remoteData.set(2, "host text");
  emitOffer(2, [WIRE_TEXT_MIME]);
  await flush();

  assert.deepEqual(pending, ["host text"]);
  assert.equal(session.pendingCopy, "host text");
  allowWrite = true;
  assert.equal(await session.copyToBrowser(), true);
  assert.deepEqual(written, ["host text"]);
  assert.equal(session.pendingCopy, null);
  session.stop();
});

test("browser copy announces ClipOffer and serves UTF-8 bytes when host pastes", async () => {
  const { link, offers, emitState, hostPaste } = fakeLink();
  let local = "from browser";
  const browser: BrowserClipboard = {
    readText: async () => local,
    writeText: async () => {},
    isVisible: () => true,
  };
  const session = new ClipboardSession(link, browser, { onChange() {}, onPendingCopy() {} }, true);
  session.start();
  emitState(true);

  await session.syncFromBrowser();
  assert.equal(offers.length, 1);
  assert.deepEqual(offers[0], { seq: 1, mimes: [WIRE_TEXT_MIME] });

  // Dedups unchanged local clipboard.
  await session.syncFromBrowser();
  assert.equal(offers.length, 1);

  // Host pastes seq 1 -> gets UTF-8 bytes; stale seq 0 -> STALE.
  const ans = hostPaste(1);
  assert.equal(ans.status, CLIP_FETCH_OK);
  if ("bytes" in ans) assert.equal(new TextDecoder().decode(ans.bytes), "from browser");
  assert.equal(hostPaste(0).status, CLIP_FETCH_STALE);

  // DOM paste offers new text at seq 2.
  local = "pasted via dom";
  await session.onDomPaste(local);
  assert.deepEqual(offers[1], { seq: 2, mimes: [WIRE_TEXT_MIME] });
  const ans2 = hostPaste(2);
  assert.equal(ans2.status, CLIP_FETCH_OK);
  if ("bytes" in ans2) assert.equal(new TextDecoder().decode(ans2.bytes), "pasted via dom");
  session.stop();
});

test("ClipState reflects policy disabled, denied, and backend unavailable + recovery", async () => {
  const { link, emitState } = fakeLink();
  const browser: BrowserClipboard = { isVisible: () => true };
  const session = new ClipboardSession(link, browser, { onChange() {}, onPendingCopy() {} }, true);
  session.start();

  emitState(false, CLIP_REASON_BACKEND_UNAVAILABLE);
  assert.equal(session.status, "unavailable");

  // Compositor comes up -> host pushes ClipState(true, OK).
  emitState(true, CLIP_REASON_OK);
  assert.equal(session.status, "on");

  emitState(false, CLIP_REASON_NOT_PERMITTED);
  assert.equal(session.status, "denied");

  emitState(false, CLIP_REASON_POLICY_DISABLED, 0);
  assert.equal(session.status, "disabled");
  session.stop();
});

test("unsupported host marks clipboard disabled without sending ClipControl", () => {
  const { link, controls } = fakeLink(false);
  const session = new ClipboardSession(link, { isVisible: () => true }, { onChange() {}, onPendingCopy() {} }, true);
  session.start();
  assert.equal(session.status, "disabled");
  assert.deepEqual(controls, []);
  session.stop();
});

test("manual send enforces 256 KiB cap and manual pull reads latest host offer", async () => {
  const { link, offers, remoteData, emitState, emitOffer } = fakeLink();
  const session = new ClipboardSession(link, { isVisible: () => true }, { onChange() {}, onPendingCopy() {} }, true);
  session.start();
  emitState(true);

  const tooBig = await session.sendManual("x".repeat(MAX_CLIPBOARD_BYTES + 1));
  assert.deepEqual(tooBig, { ok: false, kind: "too_large" });

  const sent = await session.sendManual("manual note");
  assert.deepEqual(sent, { ok: true });
  assert.equal(offers.length, 1);

  remoteData.set(5, "pulled text");
  emitOffer(5, [WIRE_TEXT_MIME]);
  await flush();
  const pulled = await session.pullManual();
  assert.deepEqual(pulled, { ok: true, text: "pulled text" });
  session.stop();
});
