// node test/pendingPayment.test.mjs
import assert from "node:assert/strict";
import { clearPendingPayment, readPendingPayment, savePendingPayment } from "../src/lib/utils/pendingPayment.ts";

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
const payment = { userId: "u1", skuId: "sku1", orderId: "o1", sToken: "t", sProviderToken: "p", gateway: "RZP", method: "upi" };

assert.equal(readPendingPayment("u1", "sku1"), null);
savePendingPayment(payment);
assert.equal(readPendingPayment("u1", "sku1").orderId, "o1");
assert.equal(readPendingPayment("u2", "sku1"), null);
assert.equal(readPendingPayment("u1", "other-plan"), null);

const realNow = Date.now;
Date.now = () => realNow() + 31 * 60 * 1000;
assert.equal(readPendingPayment("u1", "sku1"), null);
Date.now = realNow;

clearPendingPayment();
assert.equal(readPendingPayment("u1", "sku1"), null);
console.log("ok");
