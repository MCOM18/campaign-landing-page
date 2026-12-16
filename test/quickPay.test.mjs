// node test/quickPay.test.mjs
import assert from "node:assert/strict";
import { pickQuickUpiApp, readLastPayment, saveLastPayment } from "../src/lib/utils/lastPayment.ts";

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };

assert.equal(readLastPayment("u1"), null);
saveLastPayment({ userId: "u1", method: "upi", upiApp: "paytm" });
assert.equal(readLastPayment("u1").upiApp, "paytm");
assert.equal(readLastPayment("u2"), null); // another account on the same phone
store.set("last_payment_method", "{broken");
assert.equal(readLastPayment("u1"), null);

const last = { userId: "u1", method: "upi", upiApp: "paytm" };
assert.equal(pickQuickUpiApp("android", ["phonepe", "paytm"], null), "phonepe");
assert.equal(pickQuickUpiApp("android", ["phonepe", "paytm"], last), "paytm");
assert.equal(pickQuickUpiApp("android", ["phonepe"], last), null);
assert.equal(pickQuickUpiApp("android", ["phonepe"], { userId: "u1", method: "card" }), null);
assert.equal(pickQuickUpiApp("android", ["bhim"], null), null);
assert.equal(pickQuickUpiApp("ios", ["google_pay"], null), null);
assert.equal(pickQuickUpiApp("ios", ["google_pay", "paytm"], last), "paytm");
assert.equal(pickQuickUpiApp("web", ["phonepe"], null), null);
console.log("ok");
