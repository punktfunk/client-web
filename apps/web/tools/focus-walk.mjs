// Every screen steered without a mouse, from the built Storybook in headless Chromium.
//
// Arrows: from wherever a screen puts focus, press only arrow keys until every direction from every
// stop has been tried, then compare what had focus with every enabled control on the screen. Back:
// a fresh copy of the screen, one Back, and the action the page asked for. Controller: a pad drawn
// up in the page moves, picks and goes back. Stream: it opens the menu over a stream, steers it and
// closes it, and the host hears none of that. Recovery: an element that leaves hands focus to its
// neighbour. Mouse: moving and clicking never focuses anything. Typing: in the TV form arrows pass
// over a text field, OK opens it, and Done or Back hands it back. Leaving: a page opened from disk is
// a packaged one, and Back on its navigation asks whether to leave. Hints: the TV form's bottom row
// follows the focus and what steers.
// A control that no arrow reaches, or a Back that does something else, fails the run.
//
//   npm run build-storybook -w punktfunk-web
//   npm run focus-walk -w punktfunk-web
//
// Env: STORYBOOK_STATIC (input dir), ONLY (comma-separated story-name substrings), CHROMIUM (an
// executable to use in place of Playwright's own).

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { staticServer } from "./static-server.mjs";

const ROOT = resolve(process.env.STORYBOOK_STATIC ?? "storybook-static");
const ONLY = (process.env.ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const ARROWS = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"];
/** Presses before a walk is called endless. */
const LIMIT = 6000;

const click = (page, name, group) =>
  (group ? page.getByRole("group", { name: group, exact: true }) : page).getByRole("button", { name, exact: true }).first().click();

/** Story, what Back asks for (`nav`: focus on the navigation), and what to open first. */
const WALKS = [
  { story: "home", back: "nav" },
  { story: "home-add", back: "setAdding(false)" },
  { story: "home-first-run", back: "nav" },
  { story: "library", back: "nav" },
  // Not `library-profile`: arrows reach a cover's Hide button from the top row only, since Up and
  // Down move a row a press (`library.tsx`). Tab reaches each.
  { story: "library-hidden", back: "openHidden(false)" },
  { story: "library-loading", back: "nav" },
  { story: "library-none", back: "nav" },
  { story: "settings", back: "openSettings(false)" },
  {
    story: "settings",
    name: "settings, everything shown",
    open: async (page) => {
      await click(page, "On", "Show advanced");
      await page.getByRole("tab", { name: "Display", exact: true }).click();
      await click(page, "Off", "Automatic bitrate");
    },
  },
  {
    // Leaving the tab closes the editor, so this walk stays on it.
    story: "settings",
    name: "settings, a shortcut edited",
    oneTab: true,
    open: async (page) => {
      await page.getByRole("tab", { name: "Input", exact: true }).click();
      await click(page, "Add shortcut");
      await click(page, "Choose");
    },
  },
  { story: "settings", name: "settings in the app", form: "tv", packaged: true, back: "openSettings(false)" },
  { story: "settings-streaming", back: "openSettings(false)" },
  { story: "pair", back: "back()" },
  { story: "unlock", back: "back()" },
  { story: "profiles", back: "back()" },
  { story: "seat-wait", back: "back()" },
  { story: "waiting", back: "cancelRequest()" },
  { story: "connecting", back: "back()" },
  { story: "waking", back: "back()" },
  { story: "accept", back: "back()" },
  { story: "trust", back: "back()" },
  { story: "link", back: "followLink(false)" },
  { story: "error-card", back: "back()" },
  { story: "streaming-menu", back: "openMenu(false)" },
  { story: "streaming", back: "openMenu(true)", keys: false },
];

/** Runs in the page before anything else: what the walk reads, and a controller to press. */
function helpers() {
  const top = () => [...document.querySelectorAll('[data-focus-scope], [role="dialog"]')].at(-1) ?? document.body;
  const toasts = () => (top().role === "dialog" ? [] : document.querySelectorAll('[data-focus-group="toast"]'));
  const path = (el) => {
    // A windowed grid moves its items about, so a tile is known by its place on the shelf.
    const tile = el.closest("li[aria-posinset]");
    if (tile) return `${tile.closest("section")?.ariaLabel} ${tile.ariaPosInSet}${el.hasAttribute("data-tile") ? "" : " hide"}`;
    const steps = [];
    for (let at = el; at && at !== document.body; at = at.parentElement) steps.push([...at.parentElement.children].indexOf(at));
    return steps.reverse().join("/");
  };
  const name = (el) => (el.getAttribute("aria-label") || el.innerText || el.id || el.tagName).trim().replace(/\s+/g, " ").slice(0, 60);
  const pad = { mapping: "standard", id: "walk", index: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
  let plugged = false;
  navigator.getGamepads = () => (plugged ? [pad] : [null]);
  // A packaged page has no server. Storybook reads its index with `fetch`, which refuses `file:`.
  if (location.protocol === "file:") {
    globalThis.fetch = (url) =>
      new Promise((done, fail) => {
        const r = new XMLHttpRequest();
        r.open("GET", url);
        r.onload = () => done(new Response(r.responseText));
        r.onerror = fail;
        r.send();
      });
  }
  globalThis.walk = {
    focus: () => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const box = el.getBoundingClientRect();
      return {
        id: path(el),
        name: name(el),
        nav: !!el.closest('[data-focus-group="nav"]'),
        tab: el.role === "tab",
        seen: box.top > -2 && box.left > -2 && box.bottom < innerHeight + 2 && box.right < innerWidth + 2,
      };
    },
    controls: (oneTab) =>
      [top(), ...toasts()]
        .flatMap((root) => [...root.querySelectorAll("button, a[href], input, select, textarea, [role=slider]")])
        .filter((el) => !el.disabled && el.getClientRects().length && !el.closest('[aria-hidden="true"], [inert]'))
        .filter((el) => !oneTab || el.role !== "tab" || el.ariaSelected === "true")
        .map((el) => [path(el), name(el)]),
    calls: () => {
      const actions = globalThis.__STORYBOOK_PREVIEW__.currentRender.story.initialArgs.actions;
      return Object.entries(actions).flatMap(([n, spy]) => spy.mock.calls.map((args) => `${n}(${args.map((a) => JSON.stringify(a)).join()})`));
    },
    plug: () => {
      plugged = true;
      dispatchEvent(Object.assign(new Event("gamepadconnected"), { gamepad: pad }));
    },
    hold: (index, pressed) => {
      pad.buttons[index].pressed = pressed;
      pad.buttons[index].value = pressed ? 1 : 0;
    },
    push: (x, y) => {
      pad.axes[0] = x;
      pad.axes[1] = y;
    },
    /** What a host would have been sent, by the story that has one. */
    host: () => globalThis.__STORYBOOK_PREVIEW__.currentRender.story.initialArgs.host.mock.calls.map((args) => args.join()),
  };
}

const settled = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(() => requestAnimationFrame(r)))));

async function press(page, key) {
  await page.keyboard.press(key);
  await settled(page);
  return page.evaluate(() => walk.focus());
}

/** Every stop reachable from here by arrows alone, against every control that was on screen. */
async function explore(page, oneTab = false) {
  const read = () => page.evaluate((one) => walk.controls(one), oneTab);
  const controls = new Map(await read());
  const edges = new Map();
  const unseen = new Set();
  let at = (await page.evaluate(() => walk.focus())) ?? (await press(page, "ArrowDown"));
  if (!at) return { controls, reached: new Map(), unseen };
  const reached = new Map();
  /** The first arrow towards the closest stop with an untried one, by the moves seen so far. */
  const towards = (from) => {
    const queue = [[from, null]];
    const been = new Set([from]);
    for (const [id, step] of queue) {
      const tried = edges.get(id) ?? new Map();
      const free = ARROWS.find((a) => !tried.has(a));
      if (free) return step ?? free;
      for (const [arrow, to] of tried) {
        if (been.has(to)) continue;
        been.add(to);
        queue.push([to, step ?? arrow]);
      }
    }
    return null;
  };
  for (let n = 0; ; n++) {
    if (n > LIMIT) throw new Error("the walk does not end");
    if (!reached.has(at.id)) {
      reached.set(at.id, at.name);
      for (const [id, label] of await read()) controls.set(id, label);
      edges.set(at.id, new Map(oneTab && at.tab ? [["ArrowLeft", at.id], ["ArrowRight", at.id]] : []));
    }
    if (!at.seen) unseen.add(at.name);
    const arrow = towards(at.id);
    if (!arrow) return { controls, reached, unseen };
    const to = await press(page, arrow);
    if (!to) throw new Error(`${arrow} from "${at.name}" lost focus`);
    edges.get(at.id).set(arrow, to.id);
    at = to;
  }
}

async function main() {
  if (!existsSync(join(ROOT, "index.json"))) {
    throw new Error(`${ROOT} has no index.json — run \`npm run build-storybook -w punktfunk-web\` first`);
  }
  const server = staticServer(ROOT);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const browser = await chromium.launch({
    args: ["--allow-file-access-from-files"],
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", reducedMotion: "reduce", locale: "en-US" });
  await context.addInitScript(helpers);
  const open = async (walk) => {
    const page = await context.newPage();
    const from = walk.packaged ? pathToFileURL(ROOT).href : `http://127.0.0.1:${port}`;
    const id = walk.story.includes("--") ? walk.story : `screens--${walk.story}`;
    await page.goto(`${from}/iframe.html?id=${id}&viewMode=story&globals=form:${walk.form ?? "desk"}`, { waitUntil: "networkidle" });
    await page.waitForSelector("[data-screen]");
    await page.waitForTimeout(400);
    await walk.open?.(page);
    return page;
  };

  let failed = 0;
  const say = (ok, line) => {
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  };
  const attempt = async (name, run) => {
    if (ONLY.length && !ONLY.some((o) => name.includes(o))) return;
    try {
      await run();
    } catch (e) {
      say(false, `${name}: ${e.message}`);
    }
  };

  for (const walk of WALKS) {
    const name = walk.name ?? walk.story;
    await attempt(name, async () => {
      if (walk.keys !== false) {
        const page = await open(walk);
        const { controls, reached, unseen } = await explore(page, walk.oneTab);
        const missed = [...controls].filter(([id]) => !reached.has(id)).map(([, label]) => label);
        const hit = controls.size - missed.length;
        say(missed.length === 0, `${name}: ${hit} of ${controls.size} controls${missed.length ? `, never: ${missed.join(" | ")}` : ""}`);
        if (unseen.size) say(false, `${name}: focus off screen on ${[...unseen].join(" | ")}`);
        await page.close();
      }
      if (!walk.back) return;
      for (const [key, back] of [
        ["Escape", (page) => page.keyboard.press("Escape")],
        // As Samsung's runtime sends it.
        ["a remote's Back", (page) => page.evaluate(() => {
          const e = new KeyboardEvent("keydown", { key: "XF86Back", code: "Escape", keyCode: 10009, bubbles: true, cancelable: true });
          (document.activeElement ?? document.body).dispatchEvent(e);
        })],
      ]) {
        // A stream's Escape is the game's.
        if (walk.keys === false && key === "Escape") continue;
        const page = await open(walk);
        if (walk.keys !== false) await press(page, "ArrowDown");
        const before = await page.evaluate(() => walk.calls().length);
        await back(page);
        await settled(page);
        const [calls, at] = await page.evaluate((n) => [walk.calls().slice(n), walk.focus()], before);
        const did = calls.length ? calls.join(" ") : at?.nav ? "nav" : "nothing";
        say(did === walk.back, `${name}: ${key} → ${did}`);
        await page.close();
      }
    });
  }

  const tapOn = (page) => async (button, ms = 60) => {
    await page.evaluate((b) => walk.hold(b, true), button);
    await page.waitForTimeout(ms);
    await page.evaluate((b) => walk.hold(b, false), button);
    await page.waitForTimeout(60);
    return page.evaluate(() => walk.focus());
  };

  await attempt("controller", async () => {
    const page = await open({ story: "home" });
    const tap = tapOn(page);
    const ring = () => page.evaluate(() => document.activeElement.matches(":focus-visible"));
    // The mouse was here first: the page draws no ring for a click, and must for the pad.
    await page.mouse.move(700, 600);
    await page.mouse.click(700, 700);
    await page.evaluate(() => walk.plug());
    const first = await tap(0);
    say(!!first && (await ring()), `controller: the first press shows "${first?.name}"`);
    say((await page.evaluate(() => walk.calls().length)) === 0, "controller: and presses nothing");
    const right = await tap(15);
    say(right?.id !== first?.id, `controller: right → "${right?.name}"`);
    await tap(0);
    const item = await page.evaluate(() => document.activeElement.getAttribute("role"));
    say(item === "menuitem", `controller: A opens the menu, on a ${item}`);
    const kept = await page.evaluate(() => document.documentElement.dataset.steer);
    say(kept === "focus", `controller: still steered by ${kept}`);
    await tap(1);
    const shut = await page.evaluate(() => [document.querySelector('[role="menu"]') === null, walk.focus().id]);
    say(shut[0] && shut[1] === right?.id, "controller: B closes it, back on its button");
    await tap(14);
    await tap(0);
    const calls = await page.evaluate(() => walk.calls());
    say(calls.length === 1 && calls[0].startsWith("streamDesktop("), `controller: left, A → ${calls.join(" ")}`);
    await tap(13, 750);
    const nav = await tap(1);
    say(!!nav?.nav, `controller: B on a root screen → "${nav?.name}"`);
    await page.close();
  });

  await attempt("stream", async () => {
    const page = await open({ story: "walk-stream--controller" });
    const tap = tapOn(page);
    const A = 0, B = 1, SELECT = 8, UP = 12, DOWN = 13, LEFT = 14, RIGHT = 15;
    const hold = (button, on) => page.evaluate(([b, o]) => walk.hold(b, o), [button, on]);
    const menu = () => page.evaluate(() => !!document.querySelector('[role="menu"]:not([inert])'));
    /** What the host was sent since the last call. */
    let heard = 0;
    const news = async () => {
      const all = await page.evaluate(() => walk.host());
      return all.slice(heard, (heard = all.length)).join(" ");
    };
    const chord = async () => {
      await hold(SELECT, true);
      await page.waitForTimeout(60);
      const at = await tap(A);
      await hold(SELECT, false);
      await page.waitForTimeout(60);
      return at;
    };
    await page.evaluate(() => walk.plug());
    await tap(A);
    let said = await news();
    say(said === "4096,0,0 0,0,0", `stream: A is the game's (${said})`);
    await page.evaluate(() => walk.push(1, 0));
    await page.waitForTimeout(60);
    await news();
    await chord();
    said = await news();
    say((await menu()) && said === "32,32767,0 0,32767,0 0,0,0", `stream: Select + A opens the menu, the host left at rest (${said})`);
    await page.evaluate(() => walk.push(0, 0));
    await page.waitForTimeout(60);

    const controls = await page.evaluate(() => walk.controls());
    const reached = new Set();
    const along = async (button) => {
      for (let was = null; ; ) {
        const at = await tap(button);
        if (at) reached.add(at.id);
        if (!at || at.id === was) return;
        was = at.id;
      }
    };
    for (const way of [DOWN, UP, LEFT, RIGHT]) await along(way);
    const missed = controls.filter(([id]) => !reached.has(id)).map(([, label]) => label);
    say(missed.length === 0, `stream: the D-pad reaches ${controls.length - missed.length} of ${controls.length} controls${missed.length ? `, never: ${missed.join(" | ")}` : ""}`);

    // The picture takes focus from a click, and keys sent there would be the host's.
    await page.mouse.click(1400, 860);
    await news();
    const back = await tap(DOWN);
    said = await news();
    say(!!back && said === "", `stream: from the picture, down → "${back?.name}"${said && `, the host heard ${said}`}`);

    for (let n = 0, at = back; n < 4 && at?.name !== "Settings"; n++) at = await tap(LEFT);
    await tap(A);
    const sheet = () => page.evaluate(() => !!document.querySelector('[role="dialog"]'));
    const opened = await sheet();
    await tap(DOWN);
    await tap(B);
    said = await news();
    say(opened && !(await sheet()) && said === "", `stream: the settings open and close by controller${said && `, the host heard ${said}`}`);

    await tap(DOWN);
    const before = await page.evaluate(() => walk.calls().length);
    await chord();
    const did = await page.evaluate((n) => walk.calls().slice(n).join(" "), before);
    said = await news();
    say(!(await menu()) && did === "" && said === "", `stream: Select + A closes it and picks no row${did && `, but ${did}`}${said && `, the host heard ${said}`}`);

    await chord();
    await news();
    await hold(B, true);
    await page.waitForTimeout(60);
    const shut = !(await menu());
    // At once, while the menu still fades: the game's, and no row's.
    await tap(A);
    await hold(B, false);
    await page.waitForTimeout(60);
    said = await news();
    say(shut && said === "4096,0,0 0,0,0", `stream: B closes it unheard, and the next A is the game's (${said})`);
    await tap(B);
    said = await news();
    say(said === "8192,0,0 0,0,0", `stream: B pressed again is the game's (${said})`);
    await page.close();
  });

  await attempt("recovery", async () => {
    const page = await open({ story: "home" });
    await press(page, "ArrowDown");
    const card = await press(page, "ArrowDown");
    // The host leaves the list, as Remove host makes it.
    await page.evaluate(() => document.activeElement.closest("li").remove());
    await settled(page);
    const beside = await page.evaluate(() => walk.focus());
    say(!!beside && !beside.nav, `recovery: "${card?.name}" gone, focus on "${beside?.name}"`);
    await page.close();
  });

  await attempt("typing", async () => {
    const field = (page) =>
      page.evaluate(() => {
        const el = document.activeElement;
        return el.tagName === "INPUT" ? [el.dataset.typing ?? "always", el.value].join(":") : (walk.focus()?.name ?? "nothing");
      });
    const type = async (page, ...keys) => {
      for (const key of keys) await press(page, key);
      return field(page);
    };
    // As Samsung's runtime sends the keys of its keyboard and its remote.
    const sent = async (page, key, keyCode) => {
      await page.evaluate((init) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true })), { key, keyCode });
      await settled(page);
      return field(page);
    };
    const is = (got, want, line) => say(got === want, `typing: ${line} → ${got}`);

    let page = await open({ story: "home-first-run", form: "tv" });
    is(await type(page, "a"), "closed:", "a letter on a field nobody opened");
    is(await type(page, "Enter", "9"), "open:9", "OK, then a digit");
    is(await sent(page, "Select", 65376), "closed:9", "Done");
    is(await type(page, "ArrowDown"), "Connect", "an arrow leaves it");
    is(await type(page, "ArrowUp"), "closed:9", "an arrow comes back");
    is(await type(page, "Enter", "8"), "open:98", "OK again types at the end");
    is(await sent(page, "XF86Back", 10009), "closed:98", "Back");
    is((await page.evaluate(() => walk.calls())).join(), "", "nothing asked of the page");
    await page.close();

    page = await open({ story: "pair", form: "tv" });
    await type(page, "Enter", "1", "2");
    is(await sent(page, "Select", 65376), "closed:12", "Done on a PIN sends nothing");
    is((await page.evaluate(() => walk.calls())).join(), "", "and asks nothing");
    await page.close();

    page = await open({ story: "home", form: "tv" });
    await type(page, "ArrowRight", "Enter");
    for (let n = 0; n < 12 && (await field(page)) !== "Rename"; n++) await press(page, "ArrowDown");
    await type(page, "Enter", "Enter", "2");
    is((await sent(page, "Select", 65376)).slice(0, 6), "Stream", "Done on a host's name, focus back on a card");
    say((await page.evaluate(() => walk.calls())).join().endsWith('2")'), "typing: and the name is kept");
    await page.close();

    page = await open({ story: "home-first-run" });
    is(await type(page, "9"), "always:9", "at a desk a field takes text at once");
    await page.close();
  });

  await attempt("leaving", async () => {
    const at = (page) => page.evaluate(() => [document.querySelector('[role="dialog"] h2')?.innerText ?? "no question", walk.focus()?.name].join(", "));
    const is = (got, want, line) => say(got === want, `leaving: ${line} → ${got}`);
    let page = await open({ story: "home", form: "tv", packaged: true });
    await page.evaluate(() => {
      globalThis.left = 0;
      globalThis.tizen = { application: { getCurrentApplication: () => ({ exit: () => left++ }) } };
    });
    await press(page, "Escape");
    is(await at(page), "no question, Hosts", "Back on Hosts");
    await press(page, "Escape");
    is(await at(page), "Exit Punktfunk?, Cancel", "Back again");
    await press(page, "Escape");
    is(await at(page), "no question, Hosts", "Back from the question");
    await press(page, "Escape");
    await press(page, "Enter");
    is(`${await at(page)}, left ${await page.evaluate(() => left)}`, "no question, Hosts, left 0", "Cancel");
    await press(page, "Escape");
    await press(page, "ArrowRight");
    is(await at(page), "Exit Punktfunk?, Exit", "an arrow reaches the yes");
    await press(page, "Enter");
    say((await page.evaluate(() => left)) === 1, "leaving: yes closes the app");
    await page.close();

    page = await open({ story: "home", form: "tv" });
    for (let n = 0; n < 3; n++) await press(page, "Escape");
    is(await at(page), "no question, Hosts", "Back three times in a browser");
    await page.close();
  });

  await attempt("hints", async () => {
    const row = (page) =>
      page.evaluate(() => {
        const el = document.querySelector("main + div");
        if (!el || !el.checkVisibility({ visibilityProperty: true })) return "none";
        return [...el.children].map((hint) => (hint.firstChild.innerText || hint.querySelector("svg").classList[1]) + " " + hint.lastChild.textContent).join(", ");
      });
    const is = (got, want, line) => say(got === want, `hints: ${line} → ${got}`);
    let page = await open({ story: "home", form: "tv" });
    is(await row(page), "OK Connect, lucide-corner-down-left Back", "a host's card");
    await press(page, "Escape");
    is(await row(page), "OK Select", "the navigation in a browser");
    await page.evaluate(() => walk.plug());
    await page.evaluate(() => walk.hold(15, true));
    await page.waitForTimeout(100);
    await page.evaluate(() => walk.hold(15, false));
    await page.waitForTimeout(100);
    is(await row(page), "A Connect, B Back", "a controller");
    await page.mouse.move(700, 600);
    await page.mouse.move(720, 620);
    is(await row(page), "none", "a mouse");
    await page.close();

    page = await open({ story: "home", form: "tv", packaged: true });
    await press(page, "Escape");
    is(await row(page), "OK Select, lucide-corner-down-left Quit", "the navigation in the app");
    say((await page.getByText("Click a host").count()) === 0, "hints: Hosts asks for no click");
    await page.close();

    page = await open({ story: "pair", form: "tv" });
    is(await row(page), "OK Type, lucide-corner-down-left Back", "a closed field");
    await page.close();

    page = await open({ story: "home" });
    await press(page, "ArrowDown");
    is(await row(page), "none", "at a desk");
    await page.close();
  });

  await attempt("mouse", async () => {
    for (const story of ["home", "library", "settings"]) {
      const page = await open({ story });
      const before = await page.evaluate(() => walk.focus());
      for (let i = 1; i <= 10; i++) await page.mouse.move(i * 120, i * 70);
      await page.mouse.click(1432, 300);
      // Something the page removes by itself, as a list that reloads does.
      await page.evaluate(() => document.querySelector("main button").setAttribute("disabled", ""));
      await page.keyboard.press("Escape");
      await settled(page);
      const [at, steer] = await page.evaluate(() => [walk.focus(), document.documentElement.dataset.steer]);
      say(!before && !at?.nav && !(await page.evaluate(() => !!document.querySelector(":focus-visible"))) && steer === "pointer", `mouse: ${story} takes no focus and draws no ring`);
      await page.close();
    }
  });

  await browser.close();
  await new Promise((r) => server.close(r));
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
