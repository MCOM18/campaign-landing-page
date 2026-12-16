// node test/inApp.test.mjs
import assert from "node:assert/strict";
import { buildCarryUrl, toChromeIntent, getPlanIndex, isInAppBrowser } from "../src/lib/utils/inApp.ts";

const ua = (value) => Object.defineProperty(globalThis, "navigator", { value: { userAgent: value }, configurable: true });
ua("Mozilla/5.0 (iPhone) Instagram 300.0");
assert.equal(isInAppBrowser(), true);
ua("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36");
assert.equal(isInAppBrowser(), false);
ua("Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36");
assert.equal(isInAppBrowser(), false);
ua("Mozilla/5.0 (Linux; Android 14; wv) Chrome/130 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/450.0]");
assert.equal(isInAppBrowser(), true);

const url = buildCarryUrl("https://s.jojoapp.in/campaign/X?sCouponCode=A", "https://s.jojoapp.in/?utm_source=ig&gold=true", { plan: "1" });
assert.equal(url, "https://s.jojoapp.in/campaign/X?sCouponCode=A&utm_source=ig&gold=true&plan=1");
assert.ok(toChromeIntent(url).startsWith("intent://s.jojoapp.in/campaign/X?sCouponCode=A"));
assert.ok(toChromeIntent(url).includes(`S.browser_fallback_url=${encodeURIComponent(url)};end`));

const plans = [{ product: { nValidityDays: 365 } }, { product: { nValidityDays: 30 } }];
assert.equal(getPlanIndex(plans, "?plan=monthly"), 1);
assert.equal(getPlanIndex(plans, "?plan=1"), 1);
assert.equal(getPlanIndex(plans, "?plan=9"), 0);
assert.equal(getPlanIndex(plans, ""), 0);
console.log("ok");
