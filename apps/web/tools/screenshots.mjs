// Every screen as pixels, from the built Storybook: one PNG per story at a desktop and a phone
// width, and in the TV form at two TV sizes, by headless Chromium over `storybook-static`. The stories draw from `ui/fixtures.ts`
// with no engine behind them, so this needs no host, no wasm and no display — the console's
// `tools/screenshots.mjs`, for this client's one set of stories.
//
// CI attaches the result to every run. Nothing is asserted: a cascade's last frame and a font's
// arrival make a pixel diff flap, and a layout that drifted is for a person to see.
//
//   npm run build-storybook -w punktfunk-web      # → apps/web/storybook-static
//   npm run screenshots -w punktfunk-web          # → apps/web/screenshots/<story>-[tv-]<width>.png
//
// Env: OUT (output dir), STORYBOOK_STATIC (input dir), VIEWPORTS (`1440x900,1920x1080@tv`: `@tv`
// draws the TV form, at one device pixel per CSS pixel), SCALE (device pixels per CSS pixel for the
// desk form, 2), SETTLE (ms after the story mounts, 1500: the cascades take
// about a second), ONLY (comma-separated story-id substrings), CHROMIUM (an executable to use
// instead of the one `playwright install chromium` put down).

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { staticServer } from "./static-server.mjs";

const ROOT = resolve(process.env.STORYBOOK_STATIC ?? "storybook-static");
const OUT = resolve(process.env.OUT ?? "screenshots");
const SETTLE = Number(process.env.SETTLE ?? 1500);
const SCALE = Number(process.env.SCALE ?? 2);
const VIEWPORTS = (process.env.VIEWPORTS ?? "1440x900,390x844,1920x1080@tv,2520x1080@tv").split(",").map((v) => {
  const [size, form = "desk"] = v.trim().split("@");
  const [width, height] = size.split("x").map(Number);
  return { width, height, form };
});
const ONLY = (process.env.ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Every story of the screens, from the build's own index. */
async function listStories(rootDir) {
  const index = JSON.parse(await readFile(join(rootDir, "index.json"), "utf8"));
  return Object.values(index.entries ?? index.stories ?? {})
    .filter((e) => e.type === "story" || e.type === undefined)
    .filter((e) => (e.title ?? "").startsWith("Screens"))
    .filter((e) => ONLY.length === 0 || ONLY.some((f) => e.id.includes(f)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Where a TV picture's focus ring goes when the screen took no focus of its own: the first thing
 *  on it a person would pick, so a game or a host before the page's own buttons. */
const PICK = ["button[data-tile]", "li button", "[role=tab]", "main button:not([disabled])", "[role=toolbar] button"];

function focusOne(selectors) {
  if (document.activeElement && document.activeElement !== document.body) return;
  selectors.map((s) => document.querySelector(s)).find(Boolean)?.focus();
}

async function main() {
  if (!existsSync(join(ROOT, "index.json"))) {
    throw new Error(`${ROOT} has no index.json — run \`npm run build-storybook -w punktfunk-web\` first`);
  }
  const stories = await listStories(ROOT);
  if (stories.length === 0) throw new Error("no Screens/* stories in the build");
  await mkdir(OUT, { recursive: true });

  const server = staticServer(ROOT);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await chromium.launch({
    args: ["--force-color-profile=srgb"],
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
  });

  let ok = 0;
  const wanted = stories.length * VIEWPORTS.length;
  for (const { form, ...viewport } of VIEWPORTS) {
    const tv = form === "tv";
    const context = await browser.newContext({ viewport, deviceScaleFactor: tv ? 1 : SCALE, colorScheme: "dark" });
    const shot = `${tv ? "tv-" : ""}${viewport.width}`;
    for (const story of stories) {
      const page = await context.newPage();
      const file = join(OUT, `${story.id}-${shot}.png`);
      try {
        await page.goto(`http://127.0.0.1:${port}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story&globals=form:${form}`, {
          waitUntil: "networkidle",
          timeout: 30_000,
        });
        await page.waitForSelector("#storybook-root > *", { timeout: 20_000 });
        // Web fonts settled, else the text reflows or falls back in the shot.
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(SETTLE);
        if (tv) await page.evaluate(focusOne, PICK);
        await page.screenshot({ path: file });
        console.log(`✓ ${story.id} @ ${shot} → ${file}`);
        ok++;
      } catch (e) {
        console.warn(`✗ ${story.id} @ ${shot}: ${e.message}`);
      } finally {
        await page.close();
      }
    }
    await context.close();
  }

  await browser.close();
  await new Promise((r) => server.close(r));
  console.log(`\n${ok}/${wanted} screens captured → ${OUT}`);
  if (ok < wanted) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
