// A title's wide picture and logo, end to end on the built page: `dist/` served as the static site
// it is, `?ui=console` in headless Chromium, and a made-up host behind `page.route` with a library
// of drawn pictures: a title with both, one with only a cover, one whose pictures do not load, and
// a launcher, in two collections. The page goes the whole way to it: it checks the host's identity,
// signs in, reads the shelf and answers what the console asks for. Needs no host.
//
//   npm run build                              # the wasm, the library, the app → apps/web/dist
//   npm run pictures-e2e -w punktfunk-web      # → apps/web/screenshots/pictures-<step>.png
//
// Env: DIST (input dir), OUT (where the shots go), CHROMIUM (an executable to use instead of the
// one `playwright install chromium` put down). The shots are for a person to look at.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { staticServer } from "./static-server.mjs";

const DIST = resolve(process.env.DIST ?? "dist");
const OUT = resolve(process.env.OUT ?? "screenshots");
const HOST = "https://192.0.2.10:47990";
const VIEW = { width: 1280, height: 720 };
const DAY = 86_400_000;

/** A plane whose identity signs it: the vector the engine's own tests read. */
const { cert_hash_sha256, cert_hash_sig, host_cert_der } = JSON.parse(
  readFileSync(new URL("../../../packages/stream/src/plane-attestation-vectors.json", import.meta.url), "utf8"),
);
const PLANE = { port: 47991, cert_hash_sha256, cert_hash_sig, host_cert_der };
const FINGERPRINT = createHash("sha256").update(Buffer.from(host_cert_der, "base64")).digest("hex");

/** The library: each title's pictures by the colour that fills most of each, so a shot can be read.
 *  `null` is a picture the host names and does not have. Two platforms make two collections. */
const TITLES = [
  { id: "custom:lantern", title: "Lantern Bay", platform: "PC", art: { portrait: "#2f6f5e", hero: "#1f9d8a", logo: "#ffd84a" } },
  { id: "custom:quarry", title: "Quarry Nine", platform: "PC", art: { portrait: "#b0432f" } },
  { id: "custom:signal", title: "Lost Signal", platform: "Arcade", art: { portrait: "#5b4bb5", hero: null, logo: null } },
  { id: "custom:harbor", title: "Harbor", platform: "PC", role: "launcher", art: { portrait: "#24405f", hero: "#2d6da3", logo: "#f2f2f2" } },
];
const [LANTERN, QUARRY, SIGNAL, HARBOR] = TITLES;
const SIZES = { portrait: [600, 900], hero: [1920, 620], logo: [640, 240] };

const entries = TITLES.map(({ art, ...t }, i) => ({
  ...t,
  store: "custom",
  developer: "Placeholder Works",
  description: "A made-up title with drawn pictures.",
  release_year: 2024,
  art: Object.fromEntries(Object.keys(art).map((kind) => [kind, `/api/v1/library/art/${t.id}/${kind}`])),
  // Continue leads with what was played last. A launcher is never in it.
  ...(t.role ? {} : { stats: { last_played_unix_ms: Date.now() - (i + 1) * DAY, play_time_ms: 3_600_000, last_run_ms: 600_000, launch_count: 3 } }),
}));

/** Every picture as PNG bytes, drawn in `page`: a filled ground with a few plain shapes on it. A
 *  logo is a pill on nothing, which only a kept alpha channel shows as one. */
async function draw(page) {
  const wants = TITLES.flatMap((t) =>
    Object.entries(t.art).flatMap(([kind, color]) => (color ? [{ path: `${t.id}/${kind}`, kind, color, title: t.title, size: SIZES[kind] }] : [])),
  );
  const drawn = await page.evaluate((wants) =>
    wants.map(({ path, kind, color, title, size: [w, h] }) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
      const c = canvas.getContext("2d");
      c.fillStyle = color;
      if (kind === "logo") {
        c.beginPath();
        c.roundRect(20, 60, w - 40, h - 120, 60);
        c.fill();
        c.fillStyle = "#101418";
      } else {
        c.fillRect(0, 0, w, h);
        c.fillStyle = "rgba(255,255,255,0.14)";
        for (let i = 0; i < 4; i++) {
          c.beginPath();
          c.arc(w * (0.2 + i * 0.22), h * (0.35 + (i % 2) * 0.25), h * 0.12, 0, 7);
          c.fill();
        }
        c.fillStyle = "#ffffff";
      }
      c.font = `700 ${Math.round(kind === "hero" ? h / 8 : w / 9)}px sans-serif`;
      c.textAlign = "center";
      if (kind !== "hero") c.fillText(title, w / 2, kind === "logo" ? h / 2 + 24 : h * 0.86);
      return [path, canvas.toDataURL("image/png").split(",")[1]];
    }), wants);
  return new Map(drawn.map(([path, base64]) => [path, Buffer.from(base64, "base64")]));
}

/** What part of the shot `png` is `color`, and the mean of its upper right, where a page shows only
 *  what is behind it. Read in `page`, which decodes it. */
const read = (page, png, color) =>
  page.evaluate(async ({ png, color }) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    c.drawImage(bitmap, 0, 0);
    const { data } = c.getImageData(0, 0, bitmap.width, bitmap.height);
    const want = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
    let hits = 0;
    const behind = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (want.every((v, k) => Math.abs(v - data[i + k]) < 12)) hits++;
      const [x, y] = [(i / 4) % bitmap.width, Math.floor(i / 4 / bitmap.width)];
      if (x < bitmap.width / 2 || x > bitmap.width * 0.85 || y < 60 || y > bitmap.height / 3) continue;
      n++;
      for (let k = 0; k < 3; k++) behind[k] += data[i + k];
    }
    return { part: (hits * 4) / data.length, behind: behind.map((v) => v / n) };
  }, { png: png.toString("base64"), color });

/** What the made-up host answers, and the pictures it was asked for. */
async function host(page, pictures) {
  const asked = [];
  const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  const answers = {
    "/api/v1/health": () => json({}),
    "/api/v1/webtransport": () => json(PLANE),
    "/api/v1/auth/device/challenge": () => json({ nonce: "11".repeat(32) }),
    "/api/v1/auth/device/token": () => json({ token: "made-up", expires_at: Math.floor(Date.now() / 1000) + 3600 }),
    "/api/v1/library/page": () => json({ items: entries, platforms: [], total: entries.length }),
  };
  await page.route(`${HOST}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    const art = decodeURIComponent(pathname).split("/api/v1/library/art/")[1];
    if (art) asked.push(art);
    const body = art && pictures.get(art);
    const answer = body ? { status: 200, contentType: "image/png", body } : (answers[pathname]?.() ?? { status: 404 });
    return route.fulfill({ ...answer, headers: { "access-control-allow-origin": "*" } });
  });
  return asked;
}

async function main() {
  if (!existsSync(join(DIST, "index.html"))) throw new Error(`${DIST} has no index.html — run \`npm run build\` first`);
  await mkdir(OUT, { recursive: true });
  const server = staticServer(DIST);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({
    // The console is Skia on WebGL2; with no GPU, SwiftShader draws it.
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
  });
  try {
    const context = await browser.newContext({ viewport: VIEW, colorScheme: "dark" });
    // Draws the pictures and reads the shots, away from the page under test.
    const reader = await context.newPage();
    const pictures = await draw(reader);
    const page = await context.newPage();
    await context.addInitScript(({ host, fingerprint }) => {
      localStorage.setItem("pf.hosts", JSON.stringify({ [host]: { label: "Desk", fingerprint } }));
    }, { host: HOST, fingerprint: FINGERPRINT });
    const asked = await host(page, pictures);
    const up = page.waitForEvent("console", { predicate: (m) => m.text().includes("console up"), timeout: 60_000 });
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html?ui=console`);
    await up;

    /** Shoot until `color` is `least` to `most` of the page twice in a row, so past a move between
     *  two screens, and keep that shot as `name`. */
    const shows = async (name, color, least, most = 1) => {
      const path = join(OUT, `pictures-${name}.png`);
      let had = false;
      for (let until = Date.now() + 30_000; ; await page.waitForTimeout(500)) {
        const seen = await read(reader, await page.screenshot({ path }), color);
        const has = seen.part >= least && seen.part <= most;
        if (has && had) return seen;
        had = has;
        assert.ok(Date.now() < until, `${name}: ${color} fills ${(seen.part * 100).toFixed(1)} % of the page, see ${path}`);
      }
    };
    const press = async (...keys) => {
      for (const key of keys) await page.keyboard.press(key, { delay: 60 });
    };

    // Home opens on the title played last: its cover widens to the wide picture, the logo on it.
    const home = () => shows("home", LANTERN.art.hero, 0.07, 0.12);
    await home();
    await shows("home", LANTERN.art.logo, 0.003);
    // One with only a cover stays closed, and so does one whose wide picture does not load.
    await press("ArrowRight");
    await shows("home-cover", LANTERN.art.hero, 0, 0.001);
    await shows("home-cover", QUARRY.art.portrait, 0.02, 0.04);
    await press("ArrowRight");
    await page.waitForTimeout(1500);
    await shows("home-failed", SIGNAL.art.portrait, 0.02, 0.04);

    // A title's page: the wide picture fills it, and the logo is its heading.
    await press("ArrowLeft", "ArrowLeft");
    await home();
    await press("KeyX");
    await shows("page", LANTERN.art.hero, 0.3);
    await shows("page", LANTERN.art.logo, 0.01);
    // With only a cover the page has the cover, and behind it the cover's blurred copy: red here,
    // where the console's own background is blue.
    await press("Escape");
    await home();
    await press("ArrowRight");
    await shows("home-cover", LANTERN.art.hero, 0, 0.001);
    await press("KeyX");
    const { behind } = await shows("page-cover", QUARRY.art.portrait, 0.04);
    assert.ok(behind[0] > behind[2] * 1.5, `page-cover: ${behind.map(Math.round)} behind the page is not its cover`);

    // A launcher has its own logo and wide picture, and so has the wait before its stream.
    await press("Escape");
    await shows("home-cover", QUARRY.art.portrait, 0.02, 0.04);
    await press("ArrowDown", "ArrowDown");
    await page.waitForTimeout(1500);
    await press("KeyX");
    await shows("launcher", HARBOR.art.hero, 0.3);
    await shows("launcher", HARBOR.art.logo, 0.01);
    await press("Enter");
    await page.waitForTimeout(1500);
    await shows("wait", HARBOR.art.hero, 0.3);
    await shows("wait", HARBOR.art.logo, 0.01, 0.03);

    // The page asks the host for what it names and nothing else.
    assert.deepEqual(asked.filter((a) => a.startsWith(QUARRY.id)), [`${QUARRY.id}/portrait`]);
    assert.ok(asked.includes(`${SIGNAL.id}/hero`), "the wide picture that does not load was asked for");
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
  console.log(`pictures: every case passed → ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
