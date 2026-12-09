// The `OpusHead` a surround decoder is built from (RFC 7845 §5.1, mapping family 255), and an
// audio graph that will not start.

import { test } from "node:test";
import assert from "node:assert/strict";
import { AudioPipe, opusHead } from "./audio.ts";

test("a family-255 OpusHead carries the host's streams and mapping", () => {
  const head = opusHead(6, 4, 2, [0, 1, 4, 5, 2, 3]);
  assert.equal(new TextDecoder().decode(head.subarray(0, 8)), "OpusHead");
  assert.deepEqual([...head.subarray(8, 10)], [1, 6], "version 1, six channels");
  assert.deepEqual([...head.subarray(10, 18)], [0, 0, 0x80, 0xbb, 0, 0, 0, 0], "no pre-skip, 48 kHz, no gain");
  assert.deepEqual([...head.subarray(18)], [255, 4, 2, 0, 1, 4, 5, 2, 3]);
});

test("a graph that will not start is reported and closed", async () => {
  const contexts: Array<{ closed: boolean }> = [];
  const stubs: Record<string, unknown> = {
    AudioDecoder: class {},
    AudioWorkletNode: class {},
    AudioContext: class {
      closed = false;
      state = "suspended";
      destination = {};
      audioWorklet = { addModule: () => Promise.reject(new Error("the worklet module failed to load")) };
      constructor() {
        contexts.push(this);
      }
      close = async () => {
        this.closed = true;
      };
    },
  };
  const saved = Object.keys(stubs).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  for (const [k, v] of Object.entries(stubs)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  const error = console.error;
  console.error = () => {};
  try {
    const mod: Record<string, unknown> = { _pf_audio_frames: () => 0, _pf_audio_lost: () => 0 };
    const pipe = new AudioPipe(mod as never, 2);
    pipe.attach();
    assert.equal(typeof mod.__pfOnAudioFrame, "function");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(pipe.snapshot().state, "unsupported");
    assert.equal(contexts.length, 1);
    assert.ok(contexts[0]!.closed, "the context is closed");
    assert.equal(mod.__pfOnAudioFrame, undefined, "no frames are taken for a graph that is not there");
  } finally {
    console.error = error;
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  }
});
