// Remembers how this user last paid, so the next checkout is one tap.
// Never stores card data.
const KEY = "last_payment_method";

export const QUICK_UPI_APPS = ["phonepe", "gpay", "google_pay", "paytm", "cred"];

export interface LastPayment {
  userId: string;
  method: "upi" | "card";
  upiApp?: string;
  upiId?: string;
}

export const saveLastPayment = (payment: LastPayment): void => {
  try {
    localStorage.setItem(KEY, JSON.stringify(payment));
  } catch {
    // storage full or blocked: checkout just stays as it was
  }
};

export const readLastPayment = (userId: string | null): LastPayment | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    return saved && saved.userId === userId ? saved : null;
  } catch {
    return null;
  }
};

/** The app for the one-tap button, or null for no button. */
export const pickQuickUpiApp = (
  platform: "android" | "ios" | "web",
  apps: string[],
  last: LastPayment | null
): string | null => {
  if (platform === "web") return null;
  const usable = apps.map((a) => a.toLowerCase()).filter((a) => QUICK_UPI_APPS.includes(a));
  // Someone who has paid before gets their own app back, never a different one.
  if (last) return last.upiApp && usable.includes(last.upiApp) ? last.upiApp : null;
  // The iOS list is not detected from the phone, so don't guess there.
  return platform === "android" ? usable[0] ?? null : null;
};
