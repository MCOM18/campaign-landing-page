// The payment that was started but has no final answer yet. In-app browsers can reload
// the page while the user is in their UPI app or bank, so this has to outlive the page.
const KEY = "pending_payment";
const MAX_AGE_MS = 30 * 60 * 1000;

export interface PendingPayment {
  userId: string;
  skuId: string;
  orderId: string;
  sToken: string;
  sProviderToken: string;
  gateway: string;
  method: string;
  createdAt: number;
}

export const savePendingPayment = (payment: Omit<PendingPayment, "createdAt">): void => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...payment, createdAt: Date.now() }));
  } catch {
    // storage full or blocked: the payment can still finish on this page
  }
};

export const clearPendingPayment = (): void => {
  try {
    localStorage.removeItem(KEY);
  } catch { /* nothing to clear */ }
};

/** The unfinished payment of this user for this plan, if it is still recent. */
export const readPendingPayment = (userId: string | null, skuId: string): PendingPayment | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    const usable = saved && saved.userId === userId && saved.skuId === skuId && Date.now() - saved.createdAt < MAX_AGE_MS;
    return usable ? saved : null;
  } catch {
    return null;
  }
};
