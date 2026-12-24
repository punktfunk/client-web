// Which video sink a page gets, and what Samsung's does to the page while it plays.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { PunktfunkModule } from "./emscripten.ts";
import type { VideoStats } from "./video.ts";
import { useEnglish } from "./words.testing.ts";

useEnglish();
globalThis.requestAnimationFrame = () => 0;
const { Engine } = await import("./engine.ts");
const { askSamsung, samsungPlayer } = await import("./video-samsung.ts");

/** Run `run` on a page with these globals. */
function onPage(globals: Record<string, unknown>, run: () => void) {
  Object.assign(globalThis, { window: globalThis, ...globals });
  try {
    run();
  } finally {
    for (const key of ["window", ...Object.keys(globals)]) delete (globalThis as Record<string, unknown>)[key];
  }
}
type Answered = NonNullable<PunktfunkModule["__pfPlayer"]>["answered"];

const toolkit = { ElementaryMediaStreamSource: class {} };

/** An engine that has said `Hello`, and every player call the wasm module got. */
function hello(videoCanvas: unknown = {}) {
  const calls: string[] = [];
  const base: Record<string, unknown> = {
    HEAPU8: new Uint8Array(1),
    stringToNewUTF8: () => 0,
    _pf_player_on: (on: number) => calls.push(`on ${on}`),
    _pf_player_shown: (pts: number) => calls.push(`shown ${pts}`),
  };
  const mod = new Proxy(base, {
    get: (target, key) => (key in target ? target[key as string] : /^_[^_]/.test(String(key)) ? () => 0 : undefined),
  }) as unknown as PunktfunkModule;
  const Ctor = Engine as unknown as new (mod: unknown, opts: unknown) => object;
  const engine = new Ctor(mod, { videoCanvas, deviceName: "TV" }) as { hello(o: object): void };
  engine.hello({ width: 1920, height: 1080 });
  return { engine, mod, calls };
}

test("only a set whose toolkit has the player gets it", () => {
  for (const globals of [{}, { tizentvwasm: toolkit }, { tizen: {} }, { tizen: {}, tizentvwasm: {} }]) {
    onPage(globals, () => {
      assert.equal(samsungPlayer(), false);
      const { mod, calls } = hello();
      assert.equal(typeof mod.__pfOnAccessUnit, "function", "the page decodes");
      assert.equal(mod.__pfPlayer, undefined);
      assert.deepEqual(calls, []);
    });
  }
  onPage({ tizen: {}, tizentvwasm: toolkit }, () => {
    const { mod, calls } = hello();
    assert.equal(mod.__pfOnAccessUnit, undefined, "no access unit crosses into the page");
    assert.deepEqual(calls, ["on 1"]);
  });
});

test("the page is see-through while the player has its element, and as before after", () => {
  const calls: string[] = [];
  let onFrame: ((now: number, frame: { mediaTime: number; presentedFrames: number }) => void) | undefined;
  const video = {
    id: "",
    style: {},
    requestVideoFrameCallback: (f: typeof onFrame) => (onFrame = f),
    // The set never answers this before the track is open.
    getVideoPlaybackQuality: () => assert.fail("the video element was asked for its frame counts"),
    removeAttribute: (name: string) => calls.push(`remove ${name}`),
    load: () => calls.push("load"),
    remove: () => calls.push("gone"),
  };
  const canvas = { style: { opacity: "" }, before: () => calls.push("placed") };
  const styled = () => ({ style: { background: "ground" } });
  const document = { createElement: () => video, documentElement: styled(), body: styled() };
  onPage({ tizen: {}, tizentvwasm: toolkit, document }, () => {
    const page = hello({ ...canvas, style: canvas.style });
    page.mod.__pfPlayer!.element();
    assert.equal(video.id, "pf-player");
    assert.equal(canvas.style.opacity, "0");
    assert.equal(document.body.style.background, "transparent");
    const stats = () => (page.engine as unknown as { video: { snapshot(): VideoStats } }).video.snapshot();
    assert.deepEqual([stats().decoded, stats().dropped], [0, 0], "nothing shown yet");
    onFrame!(0, { mediaTime: 0.5, presentedFrames: 3 });
    assert.deepEqual(page.calls, ["on 1", "shown 0.5"]);
    assert.deepEqual([stats().decoded, stats().dropped], [3, 0], "three composed");
    page.mod.__pfPlayer!.detach();
    assert.deepEqual(calls, ["placed", "remove src", "load", "gone"]);
    onFrame!(0, { mediaTime: 0.6, presentedFrames: 4 });
    assert.equal(page.calls.length, 2, "a frame of a destroyed player is not reported");
    (page.engine as unknown as { video: { close(): void } }).video.close();
    assert.equal(page.calls.at(-1), "on 0");
    assert.equal(canvas.style.opacity, "");
    assert.equal(document.body.style.background, "ground");
    assert.equal(page.mod.__pfPlayer, undefined);
  });
});

test("the set is asked once what it takes, on an element nobody sees", async () => {
  const calls: string[] = [];
  const video = { style: {}, removeAttribute() {}, load() {}, remove: () => calls.push("gone") };
  const document = { createElement: () => video, body: { append: () => calls.push("placed") } };
  const webapis = { productinfo: { isUdPanelSupported: () => true } };
  const page = { tizen: {}, webapis, document, window: globalThis, innerWidth: 2520, innerHeight: 1080 };
  const ask = (answer: (say: Answered) => void, asks = 1) => {
    const mod = {
      _pf_player_ask: (...args: number[]) => {
        calls.push(`ask ${args}`);
        mod.__pfPlayer!.element();
        answer(mod.__pfPlayer!.answered);
        return asks;
      },
      _pf_player_on: (on: number) => {
        calls.push(`on ${on}`);
        mod.__pfPlayer!.detach();
      },
    } as unknown as PunktfunkModule;
    return askSamsung(mod).then((answers) => (assert.equal(mod.__pfPlayer, undefined), answers));
  };
  Object.assign(globalThis, page);
  try {
    assert.deepEqual(await ask((say) => say(0x07, true, 4, 3)), { mask: 0x07, tenBit: true, scale: [4, 3] });
    assert.deepEqual(calls, ["ask 2520,1080,1", "placed", "on 0", "gone"]);
    const unasked = { mask: 0x03, tenBit: false };
    assert.deepEqual(await ask(() => {}, 0), unasked, "a toolkit that does not check a track");
    assert.deepEqual(await ask((say) => say(0, false, 1, 1)), unasked, "no to everything");
  } finally {
    for (const key of Object.keys(page)) delete (globalThis as Record<string, unknown>)[key];
  }
});

test("an automatic size is the page's, at the scale the set takes", () => {
  const { engine } = hello();
  const size = (scale?: [number, number], w = 2520, h = 1080) => {
    Object.assign(engine, { codecs: { mask: 1, tenBit: false, ...(scale ? { scale } : {}) } });
    return (engine as unknown as { automaticSize(w: number, h: number): [number, number] }).automaticSize(w, h);
  };
  assert.deepEqual(size(), [2520, 1080], "a browser's is its page's");
  assert.deepEqual(size([4, 3]), [3360, 1440]);
  assert.deepEqual(size([2, 1], 1920, 1080), [3840, 2160]);
  assert.deepEqual(size([5, 4], 1366, 768), [1706, 960], "even");
});

test("a codec the player gives up is replaced by the other ones, 10 bits still on offer", () => {
  onPage({ tizen: {}, tizentvwasm: toolkit }, () => {
    const { engine, mod } = hello();
    const offers: number[][] = [];
    Object.assign(mod, { _pf_session_codecs: (...args: number[]) => offers.push(args) });
    Object.assign(engine, {
      codecs: { mask: 0x07, tenBit: true },
      origin: "https://host",
      streamed: { width: 1920, height: 1080, fps: 120 },
      state: { kind: "streaming" },
      dialBox() {},
      stopSession() {},
    });
    mod.__pfPlayer!.failed(0x01);
    assert.deepEqual(offers, [[0x06, 2, 0]]);
  });
});

test("a size the host keeps too large is dialled again as the page's own, once", () => {
  onPage({ tizen: {}, tizentvwasm: toolkit }, () => {
    const { engine, mod } = hello();
    let dials = 0;
    const gone: number[] = [];
    Object.assign(engine, {
      origin: "https://host",
      streamed: { width: 3360, height: 1440, fps: 60, page: [2520, 1080] },
      state: { kind: "streaming" },
      dialBox: () => dials++,
      stopSession() {},
      undecodable: (codec: number) => gone.push(codec),
    });
    mod.__pfPlayer!.redial();
    const { streamed } = engine as unknown as { streamed: unknown };
    assert.deepEqual(streamed, { width: 2520, height: 1080, fps: 60, page: [2520, 1080] });
    assert.equal(dials, 1);
    mod.__pfPlayer!.redial();
    assert.deepEqual([dials, gone.length], [1, 1], "nothing smaller to dial: the codec is given up");
  });
});
