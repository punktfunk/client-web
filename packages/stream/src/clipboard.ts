// The shared clipboard: what is copied on the host goes on this device's clipboard at once, and
// what this device holds goes to the host when someone pastes there.
//
// A copy made here waits for the paste. A page can't tell a password manager's copy from any
// other, and one offered by itself would land in the clipboard history of the host.

import type { Carrier, PunktfunkModule, Transfer } from "./emscripten.ts";

/** `HOST_CAP_CLIPBOARD` in `Welcome::host_caps`. */
export const HOST_CAP_CLIPBOARD = 0x02;

/** The formats shared, by their number in `rust/clipboard.rs`. */
const TYPES = ["text/plain", "text/html", "image/png"] as const;

/** One copy: its bytes by format. */
type Copy = Map<number, Blob>;

/** The most bytes one format may have: core's `CLIP_FETCH_CAP`. */
const CAP = 64 * 2 ** 20;
/** Room for the frame that opens or answers a stream. */
const FRAME = 256;
/** How long a paste waits for the browser's own `paste` event, */
const EVENT_MS = 250;
/** and for a person's answer when the browser asks them first. */
const ASK_MS = 5000;
/** The offer reaches the host just ahead of the key. This is the host's time to take it up. */
const TAKE_UP_MS = 50;

/** Where a paste shortcut gets this device's clipboard from: the `paste` event the browser sends
 *  for its own shortcut, which asks nobody, or `clipboard.read()`, which may. */
export type PasteSource = "event" | "read";

/**
 * The clipboard for one session. `close` ends it. Nothing crosses unless the host shares its
 * clipboard with this device.
 */
export class ClipboardPipe {
  private readonly off = new AbortController();
  /** This device's last copy the host heard of. */
  private seq = 0;
  private offered: Copy = new Map();
  /** The host's last copy, and that copy while the browser still refuses it. */
  private hostSeq = 0;
  private placing: Copy | null = null;
  /** The text both sides hold. */
  private shared: string | undefined;
  /** Nothing was copied in another app since the two sides last held the same: the page kept
   *  the focus. A paste then takes what the host has, in every format it has it in. */
  private inStep = false;
  private heard: ((copy: Copy) => void) | null = null;

  constructor(
    private readonly mod: PunktfunkModule,
    private readonly carrier: Carrier,
  ) {
    const on = { signal: this.off.signal, capture: true };
    mod.__pfOnClipOffer = (seq, mask) => void this.take(seq, mask);
    // Firefox and Safari let a page write only right after a click or a key.
    for (const gesture of ["keydown", "mousedown", "touchend"]) addEventListener(gesture, () => void this.place(), on);
    addEventListener(
      "blur",
      () => {
        this.inStep = false;
        // What is copied over there is newer than a copy that never got here.
        this.placing = null;
      },
      // Not in the capture phase: that also hears the focus move inside the page.
      { signal: on.signal },
    );
    addEventListener("paste", (e) => this.pasted(e), on);
    mod._pf_clip_enable?.(1);
  }

  close(): void {
    this.off.abort();
    this.mod.__pfOnClipOffer = undefined;
    this.hostSeq = 0;
    this.placing = null;
    this.mod._pf_clip_enable?.(0);
  }

  // --- host to device -------------------------------------------------------------------

  /** The host's copy `seq`: fetched whole, then placed. A newer one ends it. */
  private async take(seq: number, mask: number): Promise<void> {
    this.hostSeq = seq;
    this.inStep = true;
    this.placing = null;
    const copy: Copy = new Map();
    for (const kind of TYPES.keys()) {
      if (!(mask & (1 << kind))) continue;
      const got = await this.fetch(seq, kind).catch((e: unknown) => console.warn("punktfunk: the host's copy did not arrive", e));
      if (this.hostSeq !== seq) return;
      if (got) copy.set(kind, got);
    }
    if (!copy.size) return;
    this.shared = await plain(copy);
    this.placing = copy;
    await this.place();
  }

  /** Put the host's copy on this device's clipboard. One refused for want of a click or a key
   *  waits for the next. */
  private async place(): Promise<void> {
    const copy = this.placing;
    if (!copy) return;
    try {
      await navigator.clipboard.write([new ClipboardItem(Object.fromEntries([...copy].map(([kind, blob]) => [TYPES[kind], blob])))]);
    } catch (e) {
      if ((e as DOMException).name === "NotAllowedError" && document.hasFocus()) return;
      console.warn("punktfunk: the browser did not take the host's copy", e);
    }
    if (this.placing === copy) this.placing = null;
  }

  private async fetch(seq: number, kind: number): Promise<Blob> {
    const stream = await this.carrier.openTransfer!();
    const ask = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    try {
      ask.write(this.frame((out) => this.mod._pf_clip_ask!(seq, kind, out, FRAME))).catch(() => {});
      // Closed with the ask: the host reads no further, and Firefox then fails a stream that is
      // still open on this side, the answer with it.
      ask.close().catch(() => {});
      const { said, rest } = await this.head(reader, false);
      const [ok, size] = said;
      if (!ok) throw new Error("the host no longer has it");
      const got = [rest];
      let length = rest.length;
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        got.push(r.value);
        length += r.value.length;
        if (length > CAP) throw new Error("it is over the size a copy may have");
      }
      if (size && size !== length) throw new Error("it was cut short");
      return new Blob(got as BlobPart[], { type: TYPES[kind]! });
    } catch (e) {
      reader.cancel().catch(() => {});
      throw e;
    }
  }

  // --- device to host -------------------------------------------------------------------

  /** Have the host hold what this device's clipboard holds, before the key that pastes it goes
   *  out. `null` when it already does. Call it from the key's own event. */
  paste(source: PasteSource): Promise<void> | null {
    if (this.inStep) return null;
    // A person may never answer: the key goes out without them, and a late answer is still offered.
    return source === "event" ? this.offer(this.event()) : Promise.race([this.offer(read()), sleep(ASK_MS)]);
  }

  /** What the browser's `paste` event brings, or nothing when it sends none. */
  private event(): Promise<Copy> {
    const event = new Promise<Copy>((done) => (this.heard = done));
    // Firefox sends the one for Ctrl+Shift+V and Shift+Insert to a text field alone.
    const giveBack = /Firefox\//.test(navigator.userAgent) ? focusField() : undefined;
    return Promise.race([event, sleep(EVENT_MS).then((): Copy => new Map())]).finally(() => {
      this.heard = null;
      giveBack?.();
    });
  }

  private async offer(from: Promise<Copy>): Promise<void> {
    const copy = await from.catch(() => null);
    if (!copy || this.off.signal.aborted) return;
    const text = await plain(copy);
    // ponytail: text alone tells that nothing new was copied. A picture that came from the host
    // goes back to it as PNG once the page lost the focus; compare the pixels if that hurts.
    if (copy.size && (text === undefined || text !== this.shared)) {
      this.shared = text;
      this.offered = copy;
      this.mod._pf_clip_offer?.(++this.seq, [...copy.keys()].reduce((mask, kind) => mask | (1 << kind), 0));
      await sleep(TAKE_UP_MS);
    }
    this.inStep = true;
  }

  /** The browser's paste, while a shortcut waits for it. Its data is gone after the event. */
  private pasted(e: ClipboardEvent): void {
    if (!this.heard || !e.clipboardData) return;
    e.preventDefault();
    const copy: Copy = new Map();
    for (const [kind, type] of TYPES.entries()) {
      const text = type === "image/png" ? "" : e.clipboardData.getData(type);
      const blob = text ? new Blob([text], { type }) : [...e.clipboardData.files].find((f) => f.type === type);
      if (blob) copy.set(kind, blob);
    }
    this.heard(copy);
  }

  /** Answer a stream the host opened: someone pastes there. */
  async serve(stream: Transfer): Promise<void> {
    const reader = stream.readable.getReader();
    try {
      const [seq, kind] = (await this.head(reader, true)).said;
      const blob = seq === this.seq ? this.offered.get(kind) : undefined;
      const writer = stream.writable.getWriter();
      await writer.write(this.frame((out) => this.mod._pf_clip_answer!(blob ? blob.size : -1, out, FRAME)));
      writer.releaseLock();
      if (blob) await blob.stream().pipeTo(stream.writable);
      else await stream.writable.close();
    } catch {
      // The host gave up on it, or asked for something no page has.
      reader.cancel().catch(() => {});
      stream.writable.abort().catch(() => {});
    }
  }

  // --- frames ---------------------------------------------------------------------------

  /** A stream's head, which chunks may cut anywhere, and the bytes that came behind it. */
  private async head(reader: ReadableStreamDefaultReader<Uint8Array>, ask: boolean): Promise<{ said: [number, number]; rest: Uint8Array }> {
    let got = new Uint8Array(0);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("the stream ended early");
      const more = new Uint8Array(got.length + value.length);
      more.set(got);
      more.set(value, got.length);
      got = more;
      const p = this.mod._malloc(8 + got.length);
      try {
        this.mod.HEAPU8.set(got, p + 8);
        const used = this.mod._pf_clip_head!(p + 8, got.length, ask ? 1 : 0, p);
        if (used < 0) throw new Error("not a clipboard stream");
        const said = new DataView(this.mod.HEAPU8.buffer, p, 8);
        if (used) return { said: [said.getUint32(0, true), said.getUint32(4, true)], rest: got.subarray(used) };
      } finally {
        this.mod._free(p);
      }
    }
  }

  private frame(write: (out: number) => number): Uint8Array<ArrayBuffer> {
    const out = this.mod._malloc(FRAME);
    try {
      return this.mod.HEAPU8.slice(out, out + write(out)) as Uint8Array<ArrayBuffer>;
    } finally {
      this.mod._free(out);
    }
  }
}

/** Can this browser share a clipboard at all? */
export const clipboardUsable = (): boolean => typeof ClipboardItem === "function" && !!navigator.clipboard?.write;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Move the focus to a hidden text field, until the call it returns gives it back. */
function focusField(): () => void {
  const was = document.activeElement as HTMLElement | null;
  const field = document.body.appendChild(document.createElement("textarea"));
  field.style.cssText = "position:fixed;opacity:0";
  // What is typed meanwhile is for the host.
  field.dataset["pfKeys"] = "stream";
  field.focus({ preventScroll: true });
  return () => {
    field.remove();
    was?.focus({ preventScroll: true });
  };
}

/** The text of `copy` with one kind of line end: Windows changes them in a copy it is given. */
const plain = async (copy: Copy): Promise<string | undefined> => (await copy.get(0)?.text())?.replaceAll("\r\n", "\n");

/** This device's clipboard, by the call some browsers ask the person about. */
async function read(): Promise<Copy> {
  const [item] = await navigator.clipboard.read();
  const copy: Copy = new Map();
  for (const [kind, type] of TYPES.entries()) if (item?.types.includes(type)) copy.set(kind, await item.getType(type));
  return copy;
}
