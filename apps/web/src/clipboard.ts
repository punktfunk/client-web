// Bidirectional UTF-8 text clipboard sync for a live browser stream over the
// unified session clipboard protocol (`ClipControl` / `ClipState` / `ClipOffer`
// on the control stream + per-transfer `ClipFetch` bi-streams).
//
// Coordinates the session clipboard link with the browser's Async Clipboard API,
// DOM `paste` events, and a manual dialog fallback for browsers that restrict
// background clipboard reads/writes.

import type { ClipboardLink, ClipFetchReq, ClipServeAnswer } from "@punktfunk/stream";

// Wire constants mirrored from `@punktfunk/stream` (`clipwire.ts`) so `apps/web` tests
// run directly under `node --test` without pre-building `packages/stream/dist`.
export const WIRE_TEXT_MIME = "text/plain;charset=utf-8";
export const CLIP_POLICY_TEXT = 0x01;
export const CLIP_REASON_OK = 0;
export const CLIP_REASON_BACKEND_UNAVAILABLE = 1;
export const CLIP_REASON_POLICY_DISABLED = 3;
export const CLIP_REASON_NOT_PERMITTED = 5;
export const CLIP_FETCH_OK = 0 as const;
export const CLIP_FETCH_STALE = 1 as const;
export const CLIP_FETCH_UNAVAILABLE = 2 as const;

/** Per-transfer text size cap (256 KiB). */
export const MAX_CLIPBOARD_BYTES = 256 * 1024;

export type ClipboardStatus = "off" | "on" | "disabled" | "denied" | "unavailable";

export interface BrowserClipboard {
  readText?(): Promise<string>;
  writeText?(text: string): Promise<void>;
  isVisible(): boolean;
}

export interface ClipboardCallbacks {
  onChange(): void;
  onPendingCopy(text: string): void;
}

export type ManualSendResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: "too_large" | "error"; readonly error?: string };

export type ManualPullResult =
  | { readonly ok: true; readonly text: string | null }
  | { readonly ok: false; readonly kind: "unavailable" | "too_large" | "error" };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function utf8Bytes(text: string): number {
  return encoder.encode(text).byteLength;
}

/** Browser clipboard API adapter backed by `navigator.clipboard` and `document`. */
export function domBrowserClipboard(): BrowserClipboard {
  const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  return {
    ...(clip?.readText ? { readText: () => clip.readText() } : {}),
    ...(clip?.writeText ? { writeText: (text: string) => clip.writeText(text) } : {}),
    isVisible: () => typeof document === "undefined" || document.visibilityState === "visible",
  };
}

/** True when a DOM event's target is an editable local control (dialog textarea, input, menu). */
export function isLocalTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.isContentEditable ||
    !!target.closest?.("[data-pf-keys=local]")
  );
}

/**
 * Per-stream clipboard sync controller. Created when a stream goes live and
 * stopped when it ends.
 */
export class ClipboardSession {
  private _status: ClipboardStatus;
  private _enabled: boolean;
  private _hostText = "";
  private _pendingCopy: string | null = null;
  private _refusalReason: string | undefined;

  /** Latest host offer sequence and whether it advertised UTF-8 plain text. */
  private remoteSeq = 0;
  private remoteHasText = false;
  /** Latest browser-offered sequence and UTF-8 bytes held for host paste fetches. */
  private localSeq = 0;
  private localBytes: Uint8Array | null = null;
  private lastSynced: string | null = null;

  private fetchEpoch = 0;
  private stopped = false;
  private unsubState: (() => void) | null = null;
  private unsubOffer: (() => void) | null = null;

  private readonly link: ClipboardLink;
  private readonly browser: BrowserClipboard;
  private readonly callbacks: ClipboardCallbacks;

  constructor(
    link: ClipboardLink,
    browser: BrowserClipboard,
    callbacks: ClipboardCallbacks,
    enabled: boolean,
  ) {
    this.link = link;
    this.browser = browser;
    this.callbacks = callbacks;
    this._enabled = enabled;
    this._status = !link.supported ? "disabled" : enabled ? "on" : "off";
  }

  get status(): ClipboardStatus {
    return this._status;
  }

  get enabled(): boolean {
    return this._enabled;
  }

  get hostText(): string {
    return this._hostText;
  }

  get pendingCopy(): string | null {
    return this._pendingCopy;
  }

  get refusalReason(): string | undefined {
    return this._refusalReason;
  }

  /** Subscribe to control messages, install the paste fetch handler, and announce initial state. */
  start(): void {
    if (this.stopped) return;
    if (!this.link.supported) {
      this._status = "disabled";
      this.callbacks.onChange();
      return;
    }
    this.unsubState = this.link.onState((enabled, _policy, reason) => this.onClipState(enabled, reason));
    this.unsubOffer = this.link.onOffer((seq, mimes) => this.onClipOffer(seq, mimes));
    this.link.setFetchHandler((req) => this.answerHostFetch(req));
    this.link.setEnabled(this._enabled);
  }

  /** Detach handlers and ignore any in-flight fetches. */
  stop(): void {
    this.stopped = true;
    this.unsubState?.();
    this.unsubState = null;
    this.unsubOffer?.();
    this.unsubOffer = null;
    this.link.setFetchHandler(null);
    this.localBytes = null;
  }

  /** Turn clipboard sync on or off. Ignored when the host refuses clipboard sync by policy/grant. */
  setEnabled(on: boolean): void {
    if (this.stopped) return;
    this._enabled = on;
    if (!this.link.supported || this._status === "disabled" || this._status === "denied") {
      this.callbacks.onChange();
      return;
    }
    if (!on) {
      this._status = "off";
      this._pendingCopy = null;
      this.localBytes = null;
    } else if (this._status !== "unavailable") {
      this._status = "on";
    }
    this.link.setEnabled(on);
    this.callbacks.onChange();
  }

  /** Attempt to read the browser clipboard and offer new text to the host (focus / click / Ctrl+V). */
  async syncFromBrowser(): Promise<void> {
    if (this.stopped || !this._enabled || this._status !== "on") return;
    if (!this.browser.readText) return;
    let text: string;
    try {
      text = await this.browser.readText();
    } catch {
      // Browser denied background clipboard read (common in Firefox/Safari); stay silent.
      return;
    }
    if (this.stopped || !this._enabled || this._status !== "on") return;
    if (!text || text === this.lastSynced) return;
    if (utf8Bytes(text) > MAX_CLIPBOARD_BYTES) return;
    this.offerLocalText(text);
  }

  /** Offer text captured from a non-local DOM `paste` event to the host. */
  async onDomPaste(text: string): Promise<void> {
    if (this.stopped || !this._enabled || this._status !== "on") return;
    if (!text || text === this.lastSynced) return;
    if (utf8Bytes(text) > MAX_CLIPBOARD_BYTES) return;
    this.offerLocalText(text);
  }

  /** Copy `pendingCopy` (or `text`) to the browser clipboard inside a user click gesture. */
  async copyToBrowser(text?: string): Promise<boolean> {
    const value = text ?? this._pendingCopy;
    if (value === null || !this.browser.writeText) return false;
    try {
      await this.browser.writeText(value);
      if (!this.stopped && value === this._pendingCopy) {
        this._pendingCopy = null;
        this.callbacks.onChange();
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Manual Send to host from the Clipboard dialog. */
  async sendManual(text: string): Promise<ManualSendResult> {
    if (!this.link.supported || this._status === "disabled" || this._status === "denied" || this._status === "unavailable") {
      return { ok: false, kind: "error" };
    }
    if (utf8Bytes(text) > MAX_CLIPBOARD_BYTES) {
      return { ok: false, kind: "too_large" };
    }
    if (!this._enabled) {
      this._enabled = true;
      this._status = "on";
      this.link.setEnabled(true);
    }
    this.offerLocalText(text);
    this._hostText = text;
    this._pendingCopy = null;
    this.callbacks.onChange();
    return { ok: true };
  }

  /** Manual Read from host from the Clipboard dialog. */
  async pullManual(): Promise<ManualPullResult> {
    if (!this.link.supported || this._status === "disabled" || this._status === "denied" || this._status === "unavailable") {
      return { ok: false, kind: "unavailable" };
    }
    if (!this.remoteHasText || this.remoteSeq === 0) {
      return { ok: true, text: this._hostText || null };
    }
    const res = await this.link.fetch(this.remoteSeq, WIRE_TEXT_MIME, MAX_CLIPBOARD_BYTES);
    if (this.stopped) return { ok: true, text: null };
    if (!res.ok) {
      if (res.status === CLIP_FETCH_STALE) return { ok: true, text: this._hostText || null };
      return { ok: false, kind: res.tooLarge ? "too_large" : "error" };
    }
    const text = decoder.decode(res.bytes);
    this._hostText = text;
    this.lastSynced = text;
    this.callbacks.onChange();
    return { ok: true, text };
  }

  private onClipState(enabled: boolean, reason: number): void {
    if (this.stopped) return;
    const prev = this._status;
    if (reason === CLIP_REASON_POLICY_DISABLED) {
      this._status = "disabled";
      this._pendingCopy = null;
      this.localBytes = null;
    } else if (reason === CLIP_REASON_NOT_PERMITTED) {
      this._status = "denied";
      this._pendingCopy = null;
      this.localBytes = null;
    } else if (reason === CLIP_REASON_BACKEND_UNAVAILABLE) {
      this._status = "unavailable";
    } else {
      this._status = enabled ? "on" : "off";
      if (!enabled) {
        this._pendingCopy = null;
        this.localBytes = null;
      }
    }
    this._refusalReason = undefined;
    this.callbacks.onChange();
    if (this._status === "on" && prev !== "on") {
      void this.syncFromBrowser();
    }
  }

  private onClipOffer(seq: number, mimes: string[]): void {
    if (this.stopped) return;
    this.remoteSeq = seq;
    this.remoteHasText = mimes.includes(WIRE_TEXT_MIME);
    if (!this.remoteHasText) {
      if (mimes.length === 0) {
        this._hostText = "";
        this._pendingCopy = null;
        this.callbacks.onChange();
      }
      return;
    }
    if (!this._enabled || this._status !== "on") return;
    void this.fetchRemote(seq);
  }

  private async fetchRemote(seq: number): Promise<void> {
    const epoch = ++this.fetchEpoch;
    const res = await this.link.fetch(seq, WIRE_TEXT_MIME, MAX_CLIPBOARD_BYTES);
    if (this.stopped || epoch !== this.fetchEpoch || seq !== this.remoteSeq) return;
    if (!res.ok) return;
    const text = decoder.decode(res.bytes);
    this._hostText = text;
    if (text === this.lastSynced) {
      this.callbacks.onChange();
      return;
    }
    this.lastSynced = text;
    await this.deliverToBrowser(text);
    if (!this.stopped) this.callbacks.onChange();
  }

  private offerLocalText(text: string): void {
    const bytes = encoder.encode(text);
    this.localSeq = this.localSeq === 0xffff_ffff ? 1 : this.localSeq + 1;
    this.localBytes = bytes;
    this.lastSynced = text;
    this.link.offer(this.localSeq, [WIRE_TEXT_MIME]);
  }

  private answerHostFetch(req: ClipFetchReq): ClipServeAnswer {
    if (this.stopped || !this._enabled || this._status !== "on") {
      return { status: CLIP_FETCH_UNAVAILABLE };
    }
    if (req.seq !== this.localSeq || this.localBytes === null) {
      return { status: CLIP_FETCH_STALE };
    }
    if (req.mime !== WIRE_TEXT_MIME) {
      return { status: CLIP_FETCH_UNAVAILABLE };
    }
    return { status: CLIP_FETCH_OK, bytes: this.localBytes };
  }

  private async deliverToBrowser(text: string): Promise<void> {
    if (this.browser.writeText && this.browser.isVisible()) {
      try {
        await this.browser.writeText(text);
        if (!this.stopped) this._pendingCopy = null;
        return;
      } catch {
        // Blocked without user gesture; fall through to one-click copy toast.
      }
    }
    if (!this.stopped) {
      this._pendingCopy = text;
      this.callbacks.onPendingCopy(text);
    }
  }
}
