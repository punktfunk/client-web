// Wire codec and bi-stream helpers for `punktfunk/2` clipboard transfer streams
// (`STREAM_TRANSFER` = 0x02, `ClipFetch` = 0x43, `ClipFetchHdr` = 0x44).
// Matches `crates/core/punktfunk-core/src/quic/{clipstream.rs,v2/field.rs,v2/msg.rs}` byte-for-byte.

import type { BiStream } from "./carrier/bi.ts";

export const STREAM_TRANSFER = 0x02;
export const MSG_CLIP_FETCH = 0x43;
export const MSG_CLIP_FETCH_HDR = 0x44;

export const HOST_CAP_CLIPBOARD = 0x02;

export const CLIP_POLICY_TEXT = 0x01;
export const CLIP_POLICY_FILES = 0x02;

export const CLIP_REASON_OK = 0;
export const CLIP_REASON_BACKEND_UNAVAILABLE = 1;
export const CLIP_REASON_TAKEN_OVER = 2;
export const CLIP_REASON_POLICY_DISABLED = 3;
export const CLIP_REASON_NO_FILES = 4;
export const CLIP_REASON_NOT_PERMITTED = 5;

export const CLIP_FETCH_OK = 0;
export const CLIP_FETCH_STALE = 1;
export const CLIP_FETCH_UNAVAILABLE = 2;
export const CLIP_FETCH_DENIED = 3;

export const CLIP_FILE_INDEX_NONE = 0xffff_ffff;
export const WIRE_TEXT_MIME = "text/plain;charset=utf-8";

const te = new TextEncoder();
const td = new TextDecoder();

/** Encode a QUIC RFC 9000 §16 varint. */
export function putVarint(out: number[], v: number): void {
  if (v <= 0x3f) {
    out.push(v);
  } else if (v <= 0x3fff) {
    out.push(((v >> 8) & 0x3f) | 0x40, v & 0xff);
  } else if (v <= 0x3fff_ffff) {
    out.push(((v >>> 24) & 0x3f) | 0x80, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  } else {
    const hi = Math.floor(v / 0x1_0000_0000);
    const lo = v >>> 0;
    out.push(
      ((hi >>> 24) & 0x3f) | 0xc0,
      (hi >>> 16) & 0xff,
      (hi >>> 8) & 0xff,
      hi & 0xff,
      (lo >>> 24) & 0xff,
      (lo >>> 16) & 0xff,
      (lo >>> 8) & 0xff,
      lo & 0xff,
    );
  }
}

/** Decode a QUIC varint starting at `offset`; `null` if truncated. */
export function getVarint(b: Uint8Array, offset = 0): { value: number; len: number } | null {
  if (offset >= b.length) return null;
  const first = b[offset]!;
  const len = 1 << (first >> 6);
  if (offset + len > b.length) return null;
  let v = first & 0x3f;
  for (let i = 1; i < len; i++) v = v * 256 + b[offset + i]!;
  return { value: v, len };
}

function putField(out: number[], tag: number, value: Uint8Array): void {
  putVarint(out, tag);
  putVarint(out, value.length);
  for (let i = 0; i < value.length; i++) out.push(value[i]!);
}

function u32le(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, true);
  return b;
}

function u64le(v: number): Uint8Array {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, v >>> 0, true);
  dv.setUint32(4, Math.floor(v / 0x1_0000_0000) >>> 0, true);
  return b;
}

function readUIntLE(b: Uint8Array): number | null {
  if (b.length < 1 || b.length > 8) return null;
  let v = 0;
  let mul = 1;
  for (let i = 0; i < b.length; i++) {
    v += b[i]! * mul;
    mul *= 256;
  }
  return v;
}

function frame(ty: number, body: number[]): Uint8Array {
  const head: number[] = [];
  putVarint(head, ty);
  putVarint(head, body.length);
  const out = new Uint8Array(head.length + body.length);
  out.set(head, 0);
  out.set(body, head.length);
  return out;
}

function decodeFields(body: Uint8Array): Map<number, Uint8Array> | null {
  const map = new Map<number, Uint8Array>();
  let at = 0;
  while (at < body.length) {
    const tag = getVarint(body, at);
    if (!tag) return null;
    at += tag.len;
    const len = getVarint(body, at);
    if (!len) return null;
    at += len.len;
    if (at + len.value > body.length) return null;
    map.set(tag.value, body.subarray(at, at + len.value));
    at += len.value;
  }
  return map;
}

export interface ClipFetchReq {
  readonly seq: number;
  readonly fileIndex: number;
  readonly mime: string;
}

export interface ClipFetchHdr {
  readonly status: number;
  readonly totalSize: number;
}

/** Encode `STREAM_TRANSFER` + `ClipFetch` frame as one buffer. */
export function encodeClipFetchStream(req: ClipFetchReq): Uint8Array {
  const body: number[] = [];
  putField(body, 1, u32le(req.seq));
  putField(body, 2, u32le(req.fileIndex));
  putField(body, 3, te.encode(req.mime));
  const f = frame(MSG_CLIP_FETCH, body);
  const out = new Uint8Array(1 + f.length);
  out[0] = STREAM_TRANSFER;
  out.set(f, 1);
  return out;
}

/** Encode `ClipFetchHdr` frame. */
export function encodeClipFetchHdr(hdr: ClipFetchHdr): Uint8Array {
  const body: number[] = [];
  putField(body, 1, new Uint8Array([hdr.status & 0xff]));
  putField(body, 2, u64le(hdr.totalSize));
  return frame(MSG_CLIP_FETCH_HDR, body);
}

/** Decode `ClipFetch` from its frame body. */
export function decodeClipFetchBody(body: Uint8Array): ClipFetchReq | null {
  const f = decodeFields(body);
  if (!f) return null;
  const seqB = f.get(1);
  const idxB = f.get(2);
  const mimeB = f.get(3);
  const seq = seqB ? readUIntLE(seqB) : null;
  const fileIndex = idxB ? readUIntLE(idxB) : null;
  if (seq === null || fileIndex === null || !mimeB) return null;
  return { seq: seq >>> 0, fileIndex: fileIndex >>> 0, mime: td.decode(mimeB) };
}

/** Decode `ClipFetchHdr` from its frame body. */
export function decodeClipFetchHdrBody(body: Uint8Array): ClipFetchHdr | null {
  const f = decodeFields(body);
  if (!f) return null;
  const stB = f.get(1);
  const szB = f.get(2);
  const status = stB ? readUIntLE(stB) : null;
  const totalSize = szB ? readUIntLE(szB) : null;
  if (status === null || totalSize === null) return null;
  return { status, totalSize };
}

/** Buffered reader over a `ReadableStream<Uint8Array>` for pulling exact headers + capped bodies. */
class StreamReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private buf: Uint8Array = new Uint8Array(0);
  private eof = false;

  constructor(readable: ReadableStream<Uint8Array>) {
    this.reader = readable.getReader();
  }

  private async pull(): Promise<boolean> {
    if (this.eof) return false;
    const { done, value } = await this.reader.read();
    if (done || !value) {
      this.eof = true;
      return false;
    }
    if (this.buf.length === 0) {
      this.buf = value;
    } else {
      const next = new Uint8Array(this.buf.length + value.length);
      next.set(this.buf, 0);
      next.set(value, this.buf.length);
      this.buf = next;
    }
    return true;
  }

  async readVarint(): Promise<number | null> {
    for (;;) {
      const v = getVarint(this.buf, 0);
      if (v) {
        this.buf = this.buf.subarray(v.len);
        return v.value;
      }
      if (!(await this.pull())) return null;
    }
  }

  async readExact(n: number): Promise<Uint8Array | null> {
    while (this.buf.length < n) {
      if (!(await this.pull())) return null;
    }
    const out = this.buf.slice(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  async readOneFrame(maxBody: number): Promise<{ ty: number; body: Uint8Array } | null> {
    const ty = await this.readVarint();
    if (ty === null) return null;
    const len = await this.readVarint();
    if (len === null || len > maxBody) return null;
    const body = await this.readExact(len);
    if (!body) return null;
    return { ty, body };
  }

  /** Read remaining bytes up to `maxBytes`; returns `null` if the stream exceeds `maxBytes`. */
  async readToEndCapped(maxBytes: number): Promise<Uint8Array | null> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (this.buf.length > 0) {
      total += this.buf.length;
      if (total > maxBytes) {
        void this.reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(this.buf);
      this.buf = new Uint8Array(0);
    }
    while (!this.eof) {
      const { done, value } = await this.reader.read();
      if (done) {
        this.eof = true;
        break;
      }
      if (!value || value.length === 0) continue;
      total += value.length;
      if (total > maxBytes) {
        void this.reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }

  release(): void {
    this.reader.releaseLock();
  }
}

export type ClipFetchResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly status: number; readonly tooLarge?: true };

/** Execute one outbound clipboard fetch over `stream`. */
export async function runClipFetch(
  stream: BiStream,
  seq: number,
  mime: string,
  maxBytes: number,
): Promise<ClipFetchResult> {
  const writer = stream.writable.getWriter();
  const reader = new StreamReader(stream.readable);
  try {
    await writer.write(encodeClipFetchStream({ seq, fileIndex: CLIP_FILE_INDEX_NONE, mime }));
    await writer.close();
    const f = await reader.readOneFrame(256);
    if (!f || f.ty !== MSG_CLIP_FETCH_HDR) {
      return { ok: false, status: CLIP_FETCH_UNAVAILABLE };
    }
    const hdr = decodeClipFetchHdrBody(f.body);
    if (!hdr) return { ok: false, status: CLIP_FETCH_UNAVAILABLE };
    if (hdr.status !== CLIP_FETCH_OK) return { ok: false, status: hdr.status };
    if (hdr.totalSize > maxBytes) return { ok: false, status: CLIP_FETCH_DENIED, tooLarge: true };
    const bytes = await reader.readToEndCapped(maxBytes);
    if (bytes === null) return { ok: false, status: CLIP_FETCH_DENIED, tooLarge: true };
    return { ok: true, bytes };
  } catch {
    return { ok: false, status: CLIP_FETCH_UNAVAILABLE };
  } finally {
    reader.release();
    writer.releaseLock();
  }
}

export type ClipServeAnswer =
  | { readonly status: typeof CLIP_FETCH_OK; readonly bytes: Uint8Array }
  | { readonly status: number };

/** Serve one inbound clipboard fetch stream opened by the host. */
export async function serveClipFetch(
  stream: BiStream,
  answer: (req: ClipFetchReq) => ClipServeAnswer,
): Promise<void> {
  const writer = stream.writable.getWriter();
  const reader = new StreamReader(stream.readable);
  try {
    const ty = await reader.readVarint();
    if (ty !== STREAM_TRANSFER) {
      await writer.abort();
      return;
    }
    const f = await reader.readOneFrame(1024);
    if (!f || f.ty !== MSG_CLIP_FETCH) {
      await writer.abort();
      return;
    }
    const req = decodeClipFetchBody(f.body);
    if (!req) {
      await writer.abort();
      return;
    }
    const res = answer(req);
    if (res.status === CLIP_FETCH_OK && "bytes" in res) {
      await writer.write(encodeClipFetchHdr({ status: CLIP_FETCH_OK, totalSize: res.bytes.length }));
      if (res.bytes.length > 0) await writer.write(res.bytes);
      await writer.close();
    } else {
      await writer.write(encodeClipFetchHdr({ status: res.status, totalSize: 0 }));
      await writer.close();
    }
  } catch {
    try {
      await writer.abort();
    } catch {
      // Ignore.
    }
  } finally {
    reader.release();
    writer.releaseLock();
  }
}
