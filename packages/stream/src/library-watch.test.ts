// The library watch over a scripted host, as punktfunk-core's `library_watch` tests run it.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { refetcher, watchLibrary } from "./library-watch.ts";

/** A 200 whose body is `text`, sent in pieces of `piece` characters, then ended. */
function stream(text: string, piece = 7): Response {
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += piece) c.enqueue(bytes.slice(i, i + piece));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

test("every id moves the cursor, and a change or a lost cursor asks for a fetch", async () => {
  const stop = new AbortController();
  const asked: number[] = [];
  const seen: number[] = [];
  let changes = 0;
  const body = [
    ": a comment\n\n",
    "id: 5\nevent: library.changed\ndata: {\"seq\":5}\n\n",
    "id: 5\nevent: live\ndata: {}\n\n",
    "id: 9\r\nevent: dropped\r\ndata: {}\r\n\r\n",
  ].join("");
  await watchLibrary(
    {
      open: async (since) => {
        asked.push(since);
        // The second open is the reconnect: from the last id, and the test ends there.
        if (asked.length > 1) stop.abort();
        return stream(asked.length > 1 ? "" : body);
      },
      changed: () => void changes++,
      seen: (seq) => void seen.push(seq),
    },
    3,
    stop.signal,
  );
  assert.deepEqual(seen, [5, 5, 9]);
  assert.equal(changes, 2, "live is no change");
  assert.deepEqual(asked, [3, 9]);
});

test("a host without the route stops the watch", async () => {
  for (const status of [401, 403, 404]) {
    let opens = 0;
    await watchLibrary(
      { open: async () => (opens++, new Response(null, { status })), changed: () => {}, seen: () => {} },
      0,
      new AbortController().signal,
    );
    assert.equal(opens, 1, `${status}`);
  }
});

test("only a 200 is a library: any other success is tried again", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const said = "id: 5\nevent: library.changed\ndata: {}\n\n";
  for (const answer of [() => new Response(said, { status: 206 }), () => new Response(null, { status: 204 })]) {
    const stop = new AbortController();
    const status = answer().status;
    const asked: number[] = [];
    let changes = 0;
    const watch = watchLibrary(
      { open: async (since) => (asked.push(since), answer()), changed: () => void changes++, seen: () => {} },
      3,
      stop.signal,
    );
    const pass = async (ms: number) => {
      t.mock.timers.tick(ms);
      await new Promise((r) => setImmediate(r));
    };
    await pass(0);
    assert.equal(changes, 0, `${status}: its body is no change`);
    await pass(1000);
    await pass(1999);
    assert.deepEqual(asked, [3, 3], `${status}: from the same seq, after 1 s, then 2 s`);
    await pass(1);
    assert.equal(asked.length, 3, `${status}`);
    stop.abort();
    await watch;
  }
});

test("a change during a fetch asks for one more, and a failed fetch is tried again", async () => {
  const stop = new AbortController();
  let fetches = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const changed = refetcher(
    async () => {
      fetches++;
      if (fetches === 1) await gate;
      if (fetches === 2) throw new Error("host away");
    },
    stop.signal,
    0,
  );
  changed();
  changed();
  changed();
  release();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetches, 3, "one fetch, one for the changes during it, one retry");
  stop.abort();
});
