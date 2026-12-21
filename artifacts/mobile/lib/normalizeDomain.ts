/**
 * Turns whatever the user typed, pasted or navigated to into one canonical
 * hostname.
 *
 * One hostname per site, used by the blocklist, the trustlist, the reputation
 * lookup and every UI label, so the same page cannot present itself under two
 * names. Inconsistent matching here is what makes a blocklist entry miss, a
 * report invisible, or a site look "unidentified".
 *
 * Canonicalisation applied here:
 *  - lower case (DNS is case-insensitive)
 *  - trailing root dots removed ("example.com." is the FQDN form of
 *    "example.com"; leaving the dot made blocklist and reputation lookups miss)
 *  - the "www." prefix removed, so www.example.com and example.com share one
 *    reputation record and one blocklist entry
 *  - the port, path, query and fragment dropped (URL parsing does this)
 *  - internationalised names kept in their punycode form (what the URL parser
 *    and the WebView actually use on the wire)
 *
 * `normalizeDomain` returns null for anything that is not a hostname, so
 * callers can tell "invalid input" apart from "valid but unknown domain".
 * `canonicalDomain` never returns null: it is the comparison form used for
 * blocklist, trustlist and report matching.
 */

/** Parses a URL-ish string into a lower-cased hostname, or null. */
function parseHost(input: string): string | null {
  try {
    let url = input;

    if (!/^https?:\/\//i.test(url)) {
      // Anything with a scheme of its own (about:, data:, file:, chrome:) has
      // no hostname and must not be re-parsed as https. "localhost:3000" and
      // "example.com:8080" are host:port, not schemes.
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return null;
      if (/^(about|data|file|javascript|blob|chrome|content|intent|mailto|tel|view-source):/i.test(url)) {
        return null;
      }
      url = "https://" + url;
    }

    const parsed = new URL(url);
    let hostname = parsed.hostname.toLowerCase();

    // "example.com." is a valid absolute name; the trailing dot is the DNS root.
    while (hostname.endsWith(".")) {
      hostname = hostname.slice(0, -1);
    }

    if (hostname.startsWith("www.")) {
      hostname = hostname.slice(4);
    }

    return hostname || null;
  } catch {
    return null;
  }
}

/**
 * Canonical hostname for a URL, or null when the input has no hostname.
 *
 * Accepts: example.com, www.example.com, example.com., EXAMPLE.com,
 * example.com:8080, https://example.com/a?b, münchen.de, 192.168.1.1,
 * localhost, [::1].
 */
export function normalizeDomain(input: string): string | null {
  if (!input || typeof input !== "string") return null;

  const trimmed = input.trim();
  if (!trimmed) return null;

  const host = parseHost(trimmed);
  if (!host) return null;

  if (host.length < 2) return null;

  const isIpv6 = /^\[[0-9a-f:.]+\]$/i.test(host);
  if (!host.includes(".") && host !== "localhost" && !isIpv6) return null;

  return host;
}

/**
 * Comparison form for stored lists and records.
 *
 * Legacy installs and imported backups can hold entries that were never
 * normalised ("www.Example.com", "example.com.", "https://example.com/path").
 * Comparing those to a live hostname with `includes()` silently failed — a
 * blocked domain still loaded and a reported domain still looked unknown.
 *
 * This never returns null, so `canonicalDomain(a) === canonicalDomain(b)` is a
 * total comparison. It only widens matching between forms of the *same* host;
 * it cannot make a different domain match.
 */
export function canonicalDomain(input: string): string {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) return "";

  const normalized = normalizeDomain(raw);
  if (normalized) return normalized;

  // Not a full URL: take the authority part and strip the same decorations.
  return raw
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .split(/[/?#]/)[0]
    .replace(/:\d{1,5}$/, "")
    .replace(/^www\./, "")
    .replace(/\.+$/, "");
}

/** True when both inputs name the same canonical host. */
export function sameDomain(a: string, b: string): boolean {
  const left = canonicalDomain(a);
  if (!left) return false;
  return left === canonicalDomain(b);
}

/**
 * True when the input is something the WebView should load, rather than a
 * search query.
 *
 * The previous rule was `/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z]{2,})+/i`,
 * which rejected several things people type and then quietly sent them to
 * Google: an IPv4 address, "localhost:3000", a trailing-dot FQDN
 * ("example.com."), an internationalised name ("münchen.de") and anything whose
 * last label is not ASCII letters. Those are real navigations, not queries.
 *
 * A query with a space is always a search: "cat videos" and "site:gov OR
 * site:edu" must never be turned into a hostname. So is a bare number pair like
 * "1.5" or "3.14", which is a number, not a hostname.
 */
export function isLikelyUrl(input: string): boolean {
  if (!input || typeof input !== "string") return false;
  const trimmed = input.trim();

  if (!trimmed) return false;
  if (/\s/.test(trimmed)) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;

  // The authority is everything before the first path, query or fragment.
  const authority = trimmed.split(/[/?#]/)[0];
  const hostPart = authority.replace(/:\d{1,5}$/, "");
  if (!hostPart) return false;

  if (hostPart === "localhost") return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostPart)) return true; // IPv4
  if (/^\[[0-9a-f:.]+\]$/i.test(hostPart)) return true; // IPv6

  // A bare host needs at least two labels; a trailing dot is allowed.
  const bare = hostPart.endsWith(".") ? hostPart.slice(0, -1) : hostPart;
  if (!bare) return false;

  const labels = bare.split(".");
  if (labels.length < 2) return false;
  if (labels.some((label) => label.length === 0)) return false;

  // "1.5" and "3.14" are numbers. A real top-level label has a letter in it.
  const tld = labels[labels.length - 1];
  if (tld.length < 2) return false;
  if (/^\d+$/.test(tld)) return false;

  return true;
}
