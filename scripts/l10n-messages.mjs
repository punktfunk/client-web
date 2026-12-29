// The page's messages: the pinned monorepo's `l10n/` crate, found through Cargo's checkout, copied
// where Paraglide reads them.
//
//   node scripts/l10n-messages.mjs
//
// Copies `messages/{common,client,browser,host,console}/<locale>.json` for the source language and
// every shipped one into `apps/web/l10n/<part>/` (git-ignored), and writes the same locale list into
// `apps/web/project.inlang/settings.json`. The shipped list has one source: `locales.json`. A
// language the monorepo has not shipped is a draft and is not copied.

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkout } from "../packages/stream/src/checkout.testing.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "apps", "web");
const PARTS = ["common", "client", "browser", "host", "console"];

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const crate = join(checkout(), "l10n");
const { source, shipped } = read(join(crate, "locales.json"));
const locales = [...new Set([source, ...shipped])];

rmSync(join(web, "l10n"), { recursive: true, force: true });
for (const part of PARTS) {
  mkdirSync(join(web, "l10n", part), { recursive: true });
  for (const locale of locales) {
    const dest = join(web, "l10n", part, `${locale}.json`);
    try {
      copyFileSync(join(crate, "messages", part, `${locale}.json`), dest);
    } catch (e) {
      // A part may lack a shipped language; it reads the source's text. The source itself may not be absent.
      if (e.code !== "ENOENT" || locale === source) throw e;
    }
    const extra = join(web, "l10n-extra", part, `${locale}.json`);
    if (existsSync(extra) && existsSync(dest)) {
      const merged = { ...read(extra), ...read(dest) };
      writeFileSync(dest, `${JSON.stringify(merged, null, 2)}\n`);
    }
  }
}

// Only the two lines that follow the monorepo; the rest of the file is hand-written.
const settingsPath = join(web, "project.inlang", "settings.json");
const settings = readFileSync(settingsPath, "utf8")
  .replace(/"baseLocale": "[^"]*"/, `"baseLocale": ${JSON.stringify(source)}`)
  .replace(/"locales": \[[^\]]*\]/, `"locales": ${JSON.stringify(locales).replaceAll(",", ", ")}`);
writeFileSync(settingsPath, settings);
console.log(`l10n: ${locales.join(", ")} from ${crate}`);
