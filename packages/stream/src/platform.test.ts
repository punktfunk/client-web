// `apple()` reads the user agent on every call, so a test can change it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { apple } from "./platform.ts";

const asPage = (ua: string) => {
  Object.defineProperty(navigator, "userAgent", { value: ua, configurable: true });
  try {
    return apple();
  } finally {
    delete (navigator as { userAgent?: unknown }).userAgent;
  }
};

test("Apple platforms are a Mac, an iPhone and an iPad, in mobile or desktop mode", () => {
  assert.equal(asPage("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15"), true);
  assert.equal(asPage("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"), true);
  assert.equal(asPage("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"), true);
});

test("Windows, Linux, Android and Node are not Apple platforms", () => {
  assert.equal(asPage("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36"), false);
  assert.equal(asPage("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"), false);
  assert.equal(asPage("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36"), false);
  assert.equal(apple(), false);
});
