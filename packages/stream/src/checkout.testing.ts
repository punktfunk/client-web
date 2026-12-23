// The Punktfunk checkout this package's lock resolves, found through Cargo: the tests replay its
// `clients/shared/` vectors, and `scripts/l10n-messages.mjs` copies its messages.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const manifest = fileURLToPath(new URL("../Cargo.toml", import.meta.url));

function cargo(...args: string[]): string {
  // Run in the package's folder: its `rust-toolchain.toml` picks the cargo.
  const run = spawnSync("cargo", [...args, "--manifest-path", manifest], { cwd: dirname(manifest), encoding: "utf8", maxBuffer: 1 << 28 });
  if (run.status !== 0) {
    throw new Error(`cargo ${args[0]} failed${run.error ? `: ${run.error.message}` : `\n${run.stderr}`}`);
  }
  return run.stdout;
}

/** The checkout's root directory. */
export function checkout(): string {
  const metadata = () =>
    JSON.parse(cargo("metadata", "--format-version", "1", "--offline")) as { packages: { name: string; manifest_path: string }[] };
  let meta;
  try {
    meta = metadata();
  } catch {
    // The checkout is not in Cargo's cache yet.
    cargo("fetch", "--locked");
    meta = metadata();
  }
  const pkg = meta.packages.find((p) => p.name === "pf-l10n");
  if (!pkg) throw new Error("pf-l10n is not in packages/stream's dependency graph");
  return dirname(dirname(pkg.manifest_path));
}

/** The parsed `clients/shared/<name>` that every client replays. */
export const sharedVectors = (name: string): unknown =>
  JSON.parse(readFileSync(join(checkout(), "clients", "shared", name), "utf8"));
