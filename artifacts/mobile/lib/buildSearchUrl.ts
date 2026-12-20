import { isLikelyUrl } from "./normalizeDomain";

export type SearchEngine = "google_web" | "duckduckgo" | "brave";

const BLOCKED_SCHEMES = ["javascript:", "data:", "file:", "vbscript:"];

export function buildSearchUrl(input: string, engine: SearchEngine): string | null {
  if (!input || typeof input !== "string") return null;

  const trimmed = input.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  for (const scheme of BLOCKED_SCHEMES) {
    if (lower.startsWith(scheme)) return null;
  }

  if (isLikelyUrl(trimmed)) {
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return "https://" + trimmed;
  }

  const maxLength = 2000;
  const query = trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
  const encoded = encodeURIComponent(query);

  switch (engine) {
    case "google_web":
      // udm=14 = Web mode (no AI Overview, no featured snippets)
      return `https://www.google.com/search?q=${encoded}&udm=14`;
    case "duckduckgo":
      // html.duckduckgo.com — DuckDuckGo's server-rendered endpoint. The SERP
      // arrives complete in the HTML: no AI answers, no chat entry point, no
      // JavaScript required.
      //
      // The previous URL (noai.duckduckgo.com/?q=…&kae=-1&k1=-1) returned an
      // empty SPA shell — zero server-rendered results, ~2.1 MB of module
      // scripts — and in the Android WebView the document never left
      // readyState "loading" and never created <body>, so the tab stayed
      // blank. The server-rendered endpoint renders the same results without
      // waiting on that bundle.
      return `https://html.duckduckgo.com/html/?q=${encoded}`;
    case "brave":
      // summary=0 disables Brave AI Summary, source=web forces organic web results
      return `https://search.brave.com/search?q=${encoded}&summary=0&source=web`;
    default:
      return `https://www.google.com/search?q=${encoded}&udm=14`;
  }
}

/**
 * Returns true if this URL is a user-initiated Google search (needs udm=14 enforced).
 * Returns false if it already has a udm param (user is switching tabs like Images/Videos).
 */
export function isGoogleWebModeUrl(url: string): boolean {
  return /^https?:\/\/(?:www\.)?google\.[a-z.]+\/search/i.test(url) && !url.includes("udm=");
}

/**
 * Returns true if this URL is a DuckDuckGo search result page.
 *
 * Covers both the server-rendered endpoint (`html.duckduckgo.com/html/?q=`,
 * what `buildSearchUrl` now produces) and the older SPA URLs (`/?q=`,
 * `noai.duckduckgo.com/?q=`) that history and external links still contain.
 */
export function isDuckDuckGoSearch(url: string): boolean {
  return /^https?:\/\/(?:noai\.|html\.|www\.)?duckduckgo\.com\/(?:html\/)?\?/i.test(url);
}

/**
 * Returns true if this URL is a Brave Search result page.
 */
export function isBraveSearch(url: string): boolean {
  return /^https?:\/\/search\.brave\.com\/search/i.test(url);
}
