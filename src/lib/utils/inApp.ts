// Helpers for visitors inside another app's browser (Instagram, Facebook, Messenger).
// shortcut: JOJO's own app WebViews are not excluded, add their user agent here once known.
const IN_APP = /Instagram|FBAN|FBAV|FB_IAB|FB4A|Messenger|; wv\)/;
const CHROME_TRIED = "chrome_switch_tried";

export const isInAppBrowser = (): boolean =>
  typeof navigator !== "undefined" && IN_APP.test(navigator.userAgent);

export const isInAppIOS = (): boolean =>
  isInAppBrowser() && /iPhone|iPad|iPod/.test(navigator.userAgent);

/** The given page URL plus utm_* and gold params that were lost since landing, plus extras. */
export const buildCarryUrl = (
  href: string,
  sourceLink: string | null,
  extra: Record<string, string | undefined> = {}
): string => {
  const url = new URL(href);
  try {
    new URL(sourceLink || href).searchParams.forEach((value, key) => {
      if ((key.startsWith("utm_") || key === "gold") && !url.searchParams.has(key)) {
        url.searchParams.set(key, value);
      }
    });
  } catch {
    // a malformed stored link only means there is nothing to restore
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value) url.searchParams.set(key, value);
  }
  return url.toString();
};

export const toChromeIntent = (target: string): string => {
  const url = new URL(target);
  return `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(target)};end`;
};

/**
 * Call first thing in a Subscribe tap handler. Returns true when the switch to Chrome was
 * started (stop there). Android in-app only, before login only, once per visit.
 */
export const openInChrome = (extra: Record<string, string | undefined> = {}): boolean => {
  if (!isInAppBrowser() || !/Android/i.test(navigator.userAgent)) return false;
  if (localStorage.getItem("user_id") || sessionStorage.getItem(CHROME_TRIED)) return false;

  const target = buildCarryUrl(window.location.href, localStorage.getItem("source_link"), extra);
  // The fallback URL carries the marker too, in case the reload loses sessionStorage.
  if (new URL(window.location.href).searchParams.has(CHROME_TRIED)) return false;
  sessionStorage.setItem(CHROME_TRIED, "1");
  const fallback = new URL(target);
  fallback.searchParams.set(CHROME_TRIED, "1");
  window.location.href = toChromeIntent(target).replace(
    encodeURIComponent(target),
    encodeURIComponent(fallback.toString())
  );
  return true;
};

/** Index of the plan asked for by ?plan= (monthly, yearly or a list position). 0 if none. */
export const getPlanIndex = (plans: any[], search: string): number => {
  const wanted = new URLSearchParams(search).get("plan");
  if (!wanted) return 0;
  const days = (item: any) => Number((item?.product || item?.plan)?.nValidityDays || (item?.product || item?.plan)?.nValidity || 0);
  const index =
    wanted === "monthly" ? plans.findIndex((p) => days(p) > 0 && days(p) <= 31)
    : wanted === "yearly" ? plans.findIndex((p) => days(p) >= 300)
    : Number(wanted);
  return Number.isInteger(index) && index >= 0 && index < plans.length ? index : 0;
};
