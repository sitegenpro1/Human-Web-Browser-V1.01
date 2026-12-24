/**
 * Pure, dependency-free analytics rules.
 *
 * Kept separate from lib/analytics.ts so it can be unit-tested in plain Node
 * without React Native. The Android module enforces the identical rules in
 * AnalyticsPolicy.kt — two independent filters, same table.
 */

export type CleanEvent = { name: string; params: Record<string, string | number | boolean> };

/** Event -> allowed parameter names. Mirrors AnalyticsPolicy.EVENTS. */
export const EVENT_PARAMS: Record<string, readonly string[]> = {
  browser_search: ["engine"],
  ai_block_hidden: [],
  hwb_link_paired: [],
  hwb_link_pair_failed: ["reason"],
  hwb_link_transfer: ["direction", "result", "size_bucket", "mime_group"],
  feature_used: ["feature"],
  error_shown: ["area", "kind"],
  // The app's own install event. first_open is reserved and stays absent.
  hwb_first_install: [],
};

/** Parameter -> allowed values. Mirrors AnalyticsPolicy.ENUMS. */
export const ENUMS: Record<string, readonly string[]> = {
  engine: ["google_web", "duckduckgo", "brave"],
  reason: ["invalid_qr", "expired", "denied", "timeout", "network", "unknown"],
  direction: ["in", "out"],
  result: ["ok", "failed", "cancelled"],
  size_bucket: ["lt_1mb", "mb_1_10", "mb_10_100", "gte_100mb"],
  mime_group: ["image", "video", "audio", "document", "archive", "apk", "other"],
  feature: [
    "tabs",
    "bookmarks",
    "history",
    "vault",
    "firewall",
    "scanner",
    "downloads",
    "research",
    "hwb_link",
    "settings",
    "privacy",
  ],
  area: ["browser", "hwb_link", "downloads", "vault", "settings", "startup"],
  kind: ["network", "timeout", "permission", "parse", "crypto", "storage", "unknown"],
};

/** A short token only: no dots, slashes, colons, spaces or '@'. */
export const TOKEN = /^[A-Za-z0-9_+<>-]{1,40}$/;

/**
 * Returns the event to send, or null when it is not permitted or any value
 * fails the token test. Unknown parameters are dropped, never forwarded.
 */
export function sanitizeEvent(
  name: string,
  params?: Record<string, unknown>
): CleanEvent | null {
  const allowed = EVENT_PARAMS[name];
  if (!allowed) return null;

  const clean: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(params ?? {})) {
    if (!allowed.includes(key)) continue;
    if (typeof value === "boolean") {
      clean[key] = value;
      continue;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) continue;
      clean[key] = Math.trunc(value);
      continue;
    }
    if (typeof value === "string") {
      if (!TOKEN.test(value)) continue;
      const expected = ENUMS[key];
      if (expected && !expected.includes(value)) continue;
      clean[key] = value;
      continue;
    }
    // Objects, arrays, functions and null are never forwarded.
  }
  return { name, params: clean };
}

/** Coarse MIME group from the MIME type only — never from a file name. */
export function mimeGroup(mimeType: string | null | undefined): string {
  const m = String(mimeType ?? "").toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (
    m === "application/pdf" ||
    m.startsWith("text/") ||
    m.includes("word") ||
    m.includes("excel") ||
    m.includes("powerpoint")
  ) {
    return "document";
  }
  if (m.includes("zip") || m.includes("rar") || m.includes("7z") || m.includes("tar") || m.includes("gzip")) {
    return "archive";
  }
  if (m.includes("android.package")) return "apk";
  return "other";
}

/** Coarse size bucket from a byte count. */
export function sizeBucket(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "lt_1mb";
  if (bytes < 1024 * 1024) return "lt_1mb";
  if (bytes < 10 * 1024 * 1024) return "mb_1_10";
  if (bytes < 100 * 1024 * 1024) return "mb_10_100";
  return "gte_100mb";
}
