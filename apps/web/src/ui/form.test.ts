import assert from "node:assert/strict";
import { test } from "node:test";
import { DESK, formOf, TV, TV_BROWSERS } from "./form.ts";

const browser = (userAgent: string, ui: string | null = null) => formOf({ ui, packaged: false, userAgent });

/** One user agent per entry of `TV_BROWSERS`, as the device sends it. */
const TVS: Record<keyof typeof TV_BROWSERS, string> = {
  samsung: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 9.0) AppleWebKit/537.36 (KHTML, like Gecko) 120.0.6099.5/9.0 TV Safari/537.36",
  lg: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.270 Safari/537.36 WebAppManager",
  androidTv: "Mozilla/5.0 (Linux; Android 14; Google TV Streamer Build/UTTK.250729.004; wv)",
  fireTv: "Mozilla/5.0 (Linux; Android 11; AFTKM) AppleWebKit/537.36 (KHTML, like Gecko) Silk/146.1.122 like Chrome/146.0.7680.165 Safari/537.36",
  hbbTv: "Mozilla/5.0 (Linux; Andr0id 10; BRAVIA 4K VH22) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/84.0.4147.125 Safari/537.36 OPR/46.0.2207.0 OMI/4.21.0.273.DIA6.234 HbbTV/1.5.1 (+DRM; Sony; KD-43X75WL; PKG6.7480.0852EUA; ; com.sony.HE.G4.4K; ) sony.hbbtv.tv.G4.2023HE.4K LaTivu_1.0.1_2023",
  smartTv: "Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/111.0.5563.146 Odin/111.5563.5.1 Safari/537.36 Model/VIDAA-MT9602 VIDAA/9.0(Hisense;SmartTV;65A53FEVS;MTK9602/V0000.09.09A.P0930;UHD;65A5FE;)",
  xbox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox One) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 Edge/44.18363.8131",
  playStation: "Mozilla/5.0 (PlayStation; PlayStation 5/13.00) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
};

const DESKS: Record<string, string> = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  androidPhone: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
  galaxyPhone: "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
  fireTablet: "Mozilla/5.0 (Linux; Android 11; KFTRWI) AppleWebKit/537.36 (KHTML, like Gecko) Silk/126.2.1 like Chrome/126.0.6478.133 Safari/537.36",
  tizenPhone: "Mozilla/5.0 (Linux; Tizen 2.3; SAMSUNG SM-Z130H) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/1.0 Mobile Safari/537.3",
};

for (const [name, userAgent] of Object.entries(TVS)) {
  test(`${name}: the TV form, by its own entry`, () => {
    assert.match(userAgent, TV_BROWSERS[name]!);
    assert.deepEqual(browser(userAgent), TV);
  });
}

test("every entry has a user agent here", () => {
  assert.deepEqual(Object.keys(TVS), Object.keys(TV_BROWSERS));
});

for (const [name, userAgent] of Object.entries(DESKS)) {
  test(`${name}: the desk form`, () => assert.deepEqual(browser(userAgent), DESK));
}

test("the address names a form over the device", () => {
  assert.deepEqual(browser(DESKS["mac"]!, "tv"), { ...TV, keyboard: "attached" });
  assert.deepEqual(browser(TVS["samsung"]!, "web"), { ...DESK, keyboard: "onscreen" });
  assert.deepEqual(formOf({ ui: "web", packaged: true, userAgent: "" }), { ...DESK, keyboard: "onscreen" });
});

test("the gamepad console's address leaves the form to the device", () => {
  assert.deepEqual(browser(DESKS["mac"]!, "console"), DESK);
  assert.deepEqual(browser(TVS["lg"]!, "console"), TV);
});

test("a packaged page is a TV's", () => {
  assert.deepEqual(formOf({ ui: null, packaged: true, userAgent: DESKS["linux"]! }), TV);
});
