// One host's library as it changes (`GET /api/v1/library/changes`): the page's twin of
// punktfunk-core's `library_watch`. A frame carries only a seq in its `id`; `live` closes the
// catch-up after a reconnect, and `dropped` answers a cursor the host no longer holds. Every
// frame but `live` means the same: fetch the library again.

/** The first wait after a lost stream, doubling to `LAST_RETRY_MS`. */
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;
/** After a fetch that a change asked for failed. */
const REFETCH_RETRY_MS = 5_000;

/** What a watch does with the host and the shelf. */
export interface WatchIo {
  /** The stream from `since`: the host's answer, its body still unread. */
  open(since: number, signal: AbortSignal): Promise<Response>;
  /** The library changed: fetch it again. */
  changed(): void;
  /** Every `id` the host sends: where a watch opened later resumes. */
  seen(seq: number): void;
}

/**
 * Watches from `since` until `signal` aborts or the host refuses the route (401, 403, 404: an
 * older host, or a device it no longer serves). Any other end reconnects from the last `id`
 * seen, after 1 s doubling to 30 s; only a 200 is read, and starts the waits over.
 */
export async function watchLibrary(io: WatchIo, since: number, signal: AbortSignal): Promise<void> {
  let cursor = since;
  let retry = FIRST_RETRY_MS;
  while (!signal.aborted) {
    try {
      const res = await io.open(cursor, signal);
      if ([401, 403, 404].includes(res.status)) return void res.body?.cancel().catch(() => {});
      if (res.status === 200 && res.body) {
        retry = FIRST_RETRY_MS;
        await readFrames(res.body, signal, (frame) => {
          const seq = Number(frame.id);
          if (frame.id !== undefined && Number.isSafeInteger(seq) && seq >= 0) {
            cursor = seq;
            io.seen(seq);
          }
          if (frame.event === "library.changed" || frame.event === "dropped") io.changed();
        });
      } else {
        void res.body?.cancel().catch(() => {});
      }
    } catch {
      // A stream that never opened or broke off: tried again below.
    }
    if (signal.aborted) return;
    await sleep(retry, signal);
    retry = Math.min(retry * 2, LAST_RETRY_MS);
  }
}

/** One server-sent event: its `event` (`message` when unnamed) and its `id`, if it had one. */
interface Frame {
  event: string;
  id?: string;
}

/** Reads `body` as server-sent events, handing each to `each`, until it ends or `signal`
 *  aborts. A comment, a `retry` and the data lines carry nothing the watch needs. */
async function readFrames(body: ReadableStream<Uint8Array>, signal: AbortSignal, each: (frame: Frame) => void): Promise<void> {
  const reader = body.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  const text = new TextDecoder();
  let buffered = "";
  let frame: Partial<Frame> = {};
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffered += text.decode(value, { stream: true });
      let end: number;
      while ((end = buffered.search(/\r\n|\r|\n/)) >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + (buffered.startsWith("\r\n", end) ? 2 : 1));
        if (line === "") {
          if (frame.event !== undefined || frame.id !== undefined) each({ event: frame.event ?? "message", ...frame });
          frame = {};
          continue;
        }
        const colon = line.indexOf(":");
        if (colon === 0) continue;
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") frame.event = value;
        else if (field === "id") frame.id = value;
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/**
 * The fetch a change asks for, run one at a time: changes that land during a fetch ask for one
 * more after it, and a failed one is tried again 5 s later. `fetchOnce` throws on a failure.
 */
export function refetcher(fetchOnce: () => Promise<void>, signal: AbortSignal, retryMs = REFETCH_RETRY_MS): () => void {
  let owed = false;
  let running = false;
  const run = async () => {
    running = true;
    while (owed && !signal.aborted) {
      owed = false;
      try {
        await fetchOnce();
      } catch {
        owed = true;
        await sleep(retryMs, signal);
      }
    }
    running = false;
  };
  return () => {
    owed = true;
    if (!running) void run();
  };
}

/** Waits `ms`, or less once `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      done();
    }
  });
}
