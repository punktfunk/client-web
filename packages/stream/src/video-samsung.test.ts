// Which video sink a page gets, and what Samsung's does to the page while it plays.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { PunktfunkModule } from "./emscripten.ts";
import { useEnglish } from "./words.testing.ts";

useEnglish();
globalThis.requestAnimationFrame = () => 0;
const { Engine } = await import("./engine.ts");
const { samsungPlayer } = await import("./video-samsung.ts");

/** Run `run` on a page with these globals. */
function onPage(globals: Record<string, unknown>, run: () => void) {
  Object.assign(globalThis, { window: globalThis, ...globals });
  try {
    run();
  } finally {
    for (const key of ["window", ...Object.keys(globals)]) delete (globalThis as Record<string, unknown>)[key];
  }
}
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
  let onFrame: ((now: number, frame: { mediaTime: number }) => void) | undefined;
  const video = {
    id: "",
    style: {},
    requestVideoFrameCallback: (f: typeof onFrame) => (onFrame = f),
    getVideoPlaybackQuality: () => ({ totalVideoFrames: 9, droppedVideoFrames: 2 }),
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
    onFrame!(0, { mediaTime: 0.5 });
    assert.deepEqual(page.calls, ["on 1", "shown 0.5"]);
    page.mod.__pfPlayer!.detach();
    assert.deepEqual(calls, ["placed", "remove src", "load", "gone"]);
    onFrame!(0, { mediaTime: 0.6 });
    assert.equal(page.calls.length, 2, "a frame of a destroyed player is not reported");
    (page.engine as unknown as { video: { close(): void } }).video.close();
    assert.equal(page.calls.at(-1), "on 0");
    assert.equal(canvas.style.opacity, "");
    assert.equal(document.body.style.background, "ground");
    assert.equal(page.mod.__pfPlayer, undefined);
  });
});
