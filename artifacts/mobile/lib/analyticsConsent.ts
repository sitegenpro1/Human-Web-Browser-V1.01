/**
 * Analytics consent policy — pure, dependency-free, unit-testable.
 *
 * Product decision: usage analytics are ON by default where the law permits,
 * and require an explicit opt-in only where prior consent is mandatory.
 *
 * The hard part is knowing "where". This module answers with a device-locale
 * heuristic, and is deliberately conservative about it:
 *
 *   - The region comes from the device locale (Intl), NOT from IP geolocation.
 *     We never look up the user's address to decide their legal jurisdiction.
 *   - A locale region is not proof of jurisdiction. Someone travelling, using a
 *     VPN, or running a device set to another region gets the policy of that
 *     region. That is why the setting is always visible in Settings and why the
 *     user can override it either way.
 *   - When the region is missing, malformed, or not a 2-letter code, we treat it
 *     as UNKNOWN and require opt-in. Unknown is never treated as "probably fine".
 *
 * This module alone does not guarantee legal compliance. It implements a
 * documented default plus a user control; jurisdiction-specific requirements
 * (age gates, sale/share opt-outs, retention) still need legal review.
 */

export type ConsentDecision = "granted" | "denied";

/**
 * Jurisdictions where prior consent is required before non-essential analytics.
 * EEA (EU 27 + IS/LI/NO), the UK, and Switzerland.
 */
export const OPT_IN_REGIONS: ReadonlySet<string> = new Set([
  // EU 27
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR",
  "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK",
  "SI", "ES", "SE",
  // EEA beyond the EU
  "IS", "LI", "NO",
  // United Kingdom (locale may yield GB; UK kept defensively)
  "GB", "UK",
  // Switzerland
  "CH",
  // Territories that apply GDPR to their residents
  "GI", "RE", "GP", "MQ", "GF", "YT", "MF", "BL", "PM", "AX", "SJ",
]);

export type RegionSource = "locale" | "unknown";

export type RegionResult = {
  /** ISO-3166 alpha-2, or null when the locale carries no usable region. */
  region: string | null;
  source: RegionSource;
};

/**
 * Reads the region subtag from the device locale, e.g. "en-GB" -> "GB".
 * Returns null when there is nothing trustworthy to read.
 */
export function readRegion(localeHint?: string | null): RegionResult {
  try {
    const locale =
      localeHint ?? (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().locale : "");
    if (!locale || typeof locale !== "string") return { region: null, source: "unknown" };

    // "en-GB", "en_GB", "zh-Hant-TW" — take the first 2-letter alpha subtag that
    // is not the language itself.
    const parts = locale.split(/[-_]/).filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i];
      if (/^[A-Za-z]{2}$/.test(part)) {
        return { region: part.toUpperCase(), source: "locale" };
      }
    }
    return { region: null, source: "unknown" };
  } catch {
    return { region: null, source: "unknown" };
  }
}

export type PolicyReason =
  | "granted"      // user explicitly allowed
  | "denied"       // user explicitly refused
  | "default_on"   // no decision, region does not require prior consent
  | "opt_in_region" // no decision, region requires prior consent
  | "unknown_region"; // no decision, region unknown -> treated as requiring consent

export type AnalyticsPolicyState = {
  /** Collection may run. */
  enabled: boolean;
  /** An explicit opt-in is required before collection may start. */
  requiresOptIn: boolean;
  reason: PolicyReason;
  region: string | null;
};

/**
 * ISO-3166 alpha-2 codes the policy will act on. Anything outside this set (a
 * placeholder like "ZZ", a region we do not know) is treated as UNKNOWN and
 * requires consent. "Two letters" is not the same as "a real region".
 *
 * Mirrors KNOWN_REGIONS in StartupPolicy.kt; lib/__tests__/startupPolicy.test.mjs
 * fails if the two lists diverge.
 */
export const KNOWN_REGIONS: ReadonlySet<string> = new Set([
  "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT", "AU",
  "AW", "AX", "AZ", "BA", "BB", "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL",
  "BM", "BN", "BO", "BQ", "BR", "BS", "BT", "BV", "BW", "BY", "BZ", "CA", "CC",
  "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN", "CO", "CR", "CU", "CV",
  "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ", "EC", "EE", "EG",
  "EH", "ER", "ES", "ET", "FI", "FJ", "FK", "FM", "FO", "FR", "GA", "GB", "GD",
  "GE", "GF", "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS", "GT",
  "GU", "GW", "GY", "HK", "HM", "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM",
  "IN", "IO", "IQ", "IR", "IS", "IT", "JE", "JM", "JO", "JP", "KE", "KG", "KH",
  "KI", "KM", "KN", "KP", "KR", "KW", "KY", "KZ", "LA", "LB", "LC", "LI", "LK",
  "LR", "LS", "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF", "MG", "MH",
  "MK", "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT", "MU", "MV", "MW",
  "MX", "MY", "MZ", "NA", "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP", "NR",
  "NU", "NZ", "OM", "PA", "PE", "PF", "PG", "PH", "PK", "PL", "PM", "PN", "PR",
  "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW", "SA", "SB", "SC",
  "SD", "SE", "SG", "SH", "SI", "SJ", "SK", "SL", "SM", "SN", "SO", "SR", "SS",
  "ST", "SV", "SX", "SY", "SZ", "TC", "TD", "TF", "TG", "TH", "TJ", "TK", "TL",
  "TM", "TN", "TO", "TR", "TT", "TV", "TW", "TZ", "UA", "UG", "UK", "UM", "US",
  "UY", "UZ", "VA", "VC", "VE", "VG", "VI", "VN", "VU", "WF", "WS", "XK", "YE",
  "YT", "ZA", "ZM", "ZW",
]);

/**
 * Resolves the effective policy.
 *
 * An explicit user decision always wins. Otherwise the region decides, and an
 * unknown region is treated exactly like an opt-in region.
 */
export function resolvePolicy(
  decision: ConsentDecision | null,
  region: string | null
): AnalyticsPolicyState {
  if (decision === "denied") {
    return { enabled: false, requiresOptIn: false, reason: "denied", region };
  }
  if (decision === "granted") {
    return { enabled: true, requiresOptIn: false, reason: "granted", region };
  }
  if (!region) {
    return { enabled: false, requiresOptIn: true, reason: "unknown_region", region };
  }
  const key = region.toUpperCase();
  // Unknown is never "probably fine": a region we do not recognise requires
  // consent, exactly like a missing one.
  if (!KNOWN_REGIONS.has(key)) {
    return { enabled: false, requiresOptIn: true, reason: "unknown_region", region: key };
  }
  if (OPT_IN_REGIONS.has(key)) {
    return { enabled: false, requiresOptIn: true, reason: "opt_in_region", region: key };
  }
  return { enabled: true, requiresOptIn: false, reason: "default_on", region: key };
}

/** Human-readable one-liner for the Settings row. */
export function policyDescription(state: AnalyticsPolicyState): string {
  switch (state.reason) {
    case "denied":
      return "Off. You turned this off.";
    case "granted":
      return "On. You allowed anonymous usage counts.";
    case "default_on":
      return "On by default. Anonymous feature counts only — turn it off anytime.";
    case "opt_in_region":
    case "unknown_region":
      return "Off until you allow it. Your region requires consent before collecting.";
  }
}
