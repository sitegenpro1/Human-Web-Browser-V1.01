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
