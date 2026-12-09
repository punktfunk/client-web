import assert from "node:assert/strict";
import { test } from "node:test";
import { pageSettings, startMode } from "./console-settings.ts";

const page = { width: 2560, height: 1440, fps: 120, bitrateKbps: 50_000 };

test("the console starts on the page's size, rate and bitrate", () => {
  assert.deepEqual(startMode(page), {
    width: 2560,
    height: 1440,
    refresh_hz: 120,
    bitrate_kbps: 50_000,
    match_window: false,
  });
  const auto = startMode({ ...page, width: 0, height: 0, bitrateKbps: 0 });
  assert.deepEqual([auto["width"], auto["bitrate_kbps"]], [0, 0], "Native and Automatic stay 0");
  assert.equal("match_window" in auto, false, "a size of 0 leaves the console's Match window alone");
});

test("a change to another setting forwards none of the four", () => {
  const seed = { auto_wake: true, ...startMode(page) };
  assert.deepEqual(pageSettings({ ...seed, auto_wake: false }, seed), {});
});

test("only the setting the player moved reaches the page", () => {
  const seed = { ...startMode(page) };
  assert.deepEqual(pageSettings({ ...seed, bitrate_kbps: 0 }, seed), { bitrateKbps: 0 }, "Automatic is a pick");
  assert.deepEqual(pageSettings({ ...seed, width: 1920, height: 1080 }, seed), { width: 1920, height: 1080 });
  assert.deepEqual(pageSettings({ ...seed, height: 1080 }, seed), { width: 2560, height: 1080 });
  assert.deepEqual(pageSettings({ ...seed, refresh_hz: 60 }, seed), { fps: 60 });
});

test("a rate of 0 and a size that is no number stay with the page", () => {
  const seed = { ...startMode(page) };
  assert.deepEqual(pageSettings({ ...seed, refresh_hz: 0 }, seed), {});
  assert.deepEqual(pageSettings({ ...seed, width: "wide" }, seed), {});
});
