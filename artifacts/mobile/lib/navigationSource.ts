/**
 * Pure navigation rules for the WebView bridge.
 *
 * Kept dependency-free so they can be unit-tested in plain Node, without a
 * device, a WebView or React. `components/BrowserView.native.tsx` is the only
 * caller.
 */

/**
 * Decides whether a URL coming from the `url` prop should be pushed into the
 * WebView's `source`.
 *
 * The `url` prop is fed from two directions: the app (address bar, tab switch,
 * udm correction, retry) and the WebView itself (onNavigationStateChange).
 * onNavigationStateChange fires on onPageStarted, before the navigation
 * commits, so at that moment the WebView is still reporting the PREVIOUS page.
 * react-native-webview's loadSource() guard compares the incoming uri against
 * WebView.getUrl() and, because that is still the old page, issues a second
 * loadUrl() that cancels the navigation already in flight.
 *
 * Therefore a URL equal to the one the WebView already reported must not be
 * re-applied. Any other URL is an external request and is applied normally.
 */
export function shouldApplySource(nextUrl: string, reportedUrl: string | null | undefined): boolean {
  if (!nextUrl) return false;
  return nextUrl !== (reportedUrl ?? "");
}

/**
 * True when a WebView load error is a cancelled navigation rather than a real
 * failure.
 *
 * Android reports a navigation cancelled by a newer load as ERROR_UNKNOWN (-1)
 * with "net::ERR_ABORTED" in the description; iOS uses -3
 * (NSURLErrorCancelled). Matching the numeric code alone let Android aborts
 * through, which replaced a working page with the error screen.
 */
export function isBenignNavigationAbort(input: {
  code?: number | null;
  description?: string | null;
}): boolean {
  const code = typeof input.code === "number" ? input.code : -1;
  if (code === -3) return true;
  return /ERR_ABORTED/i.test(String(input.description ?? ""));
}

/**
 * True for the Brave Search endpoint itself, and false for everything else.
 *
 * Only the `search.brave.com` host matches: `brave.com` and its other
 * subdomains are ordinary websites and must keep loading normally. The app
 * shows the unavailability notice for this host instead of loading it, because
 * the endpoint answers this client with an HTTP 429 CAPTCHA.
 */
export function isBraveSearchHost(url: string): boolean {
  return /^https?:\/\/search\.brave\.com(?:[/?#]|$)/i.test(url);
}

/**
 * The query a Brave Search URL was carrying, or null.
 *
 * Used by the unavailability screen so "Search with Google" runs the same query
 * instead of dropping the user on a blank search box. Returns null for a URL
 * that is not Brave Search at all, and for Brave Search URLs without `q`
 * (the endpoint's front page), so the caller can fall back to the engine home.
 */
export function braveQueryFromUrl(url: string): string | null {
  if (!isBraveSearchHost(url)) return null;
  try {
    const q = new URL(url).searchParams.get("q");
    const trimmed = (q ?? "").trim();
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Returns the URL to load when a Brave Search navigation is missing the
 * `summary=0` parameter, or null when the URL needs no change.
 *
 * Brave suppresses its AI answer block only when `summary=0` is on the URL.
 * The block is inline text that BRAVE_AI_HIDE_SELECTORS matches zero elements
 * of, so the injected CSS is not what removes it — the parameter is. Brave's
 * own in-SERP links drop the parameter ("Next page" is
 * /search?q=…&offset=1&spellcheck=0), so the answer block came back on every
 * page after the first. Same shape as the udm=50 → udm=14 correction on
 * Google: fixed on the URL, never on the page's DOM.
 */
export function withBraveSummaryOff(url: string): string | null {
  if (!/^https?:\/\/search\.brave\.com\/search/i.test(url)) return null;
  if (/[?&]summary=0(?:&|$)/.test(url)) return null;
  if (/[?&]summary=/.test(url)) {
    return url.replace(
      /([?&]summary=)[^&]*/g,
      (_match: string, prefix: string) => prefix + "0"
    );
  }
  return url + (url.includes("?") ? "&" : "?") + "summary=0";
}
