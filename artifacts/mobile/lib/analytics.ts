import { Platform } from "react-native";

import native from "@/modules/hwb-analytics";
import {
  policyDescription,
  readRegion,
  resolvePolicy,
  type AnalyticsPolicyState,
  type ConsentDecision,
} from "./analyticsConsent";
import { mimeGroup, sanitizeEvent, sizeBucket } from "./analyticsPolicy";
import { safeGet, safeSet } from "./safeStorage";

/**
 * Product analytics, on by default where permitted.
 *
 * Consent model (see lib/analyticsConsent.ts for the policy itself):
 *   - No decision + region does not require consent  -> collection ON
 *   - No decision + region requires consent / unknown -> OFF, non-blocking notice
 *   - "denied"  -> OFF, permanently, until the user turns it back on
 *   - "granted" -> ON
 *
 * The native SDK ships with collection disabled (firebase_analytics_collection_enabled
 * = false in the module manifest) and is switched on here, per policy. That order
 * is deliberate: a user in a consent-required region is never collected from
 * before the policy has been evaluated, even for the few hundred milliseconds
 * between process start and this module running.
 *
 * What is never sent: URLs, search terms, AI prompts or responses, page content,
 * messages, file names, file paths, IP addresses, credentials, or anything typed
 * by the user. Parameters are short enum tokens only, enforced twice — here and
 * again in Kotlin (AnalyticsPolicy.kt) — so a bug on either side cannot leak.
 *
 * Operational/security diagnostics stay on the device. Nothing in this file
 * uploads logs, stack traces or error messages; only the coarse enums below.
 */

const CONSENT_KEY = "hwb_analytics_consent_v1";
const NOTICE_DISMISSED_KEY = "hwb_analytics_notice_dismissed_v1";

export type { ConsentDecision } from "./analyticsConsent";
export { policyDescription, type AnalyticsPolicyState } from "./analyticsConsent";
export { mimeGroup, sanitizeEvent, sizeBucket };
export type { CleanEvent } from "./analyticsPolicy";

let decision: ConsentDecision | null = null;
let noticeDismissed = false;
let ready = false;
let initialized = false;

let state: AnalyticsPolicyState = {
  enabled: false,
  requiresOptIn: true,
  reason: "unknown_region",
  region: null,
};

export function isReady(): boolean {
  return ready;
}

export function isEnabled(): boolean {
  return state.enabled;
}

export function getPolicy(): AnalyticsPolicyState {
  return state;
}

export function currentDecision(): ConsentDecision | null {
  return decision;
}

/**
 * True when the user must be asked before anything is collected and has not
 * answered or dismissed the notice yet. Drives a NON-BLOCKING inline notice.
 */
export function shouldShowNotice(): boolean {
  return ready && state.requiresOptIn && decision === null && !noticeDismissed;
}

/** Applies a decision to the native SDK. Never throws. */
function applyToSdk(enabled: boolean): void {
  try {
    native?.setEnabled(enabled);
  } catch {
    /* analytics is optional; it must never affect app behaviour */
  }
}

/**
 * Reads the stored decision, resolves the region policy and applies it to the
 * SDK. Idempotent: a second call returns the cached state.
 */
export async function initAnalytics(): Promise<AnalyticsPolicyState> {
  if (initialized) return state;

  const stored = await safeGet<ConsentDecision | null>(CONSENT_KEY, null);
  decision = stored === "granted" || stored === "denied" ? stored : null;
  noticeDismissed = (await safeGet<boolean>(NOTICE_DISMISSED_KEY, false)) === true;

  const { region } = readRegion();
  state = resolvePolicy(decision, region);

  // Only enable at startup. Never call setEnabled(false) here: the native side
  // purges queued data on disable, and the SDK is already off by default via the
  // module manifest, so a repeated disable would just churn the app instance id.
  if (state.enabled) applyToSdk(true);
  ready = true;
  initialized = true;
  return state;
}

/** Records an explicit decision and switches collection accordingly. */
export async function setDecision(next: ConsentDecision): Promise<AnalyticsPolicyState> {
  decision = next;
  await safeSet(CONSENT_KEY, next);
  state = resolvePolicy(next, state.region);
  applyToSdk(state.enabled);
  ready = true;
  initialized = true;
  return state;
}

/** Hides the non-blocking notice without changing the (still off) policy. */
export async function dismissNotice(): Promise<void> {
  noticeDismissed = true;
  await safeSet(NOTICE_DISMISSED_KEY, true);
}

/**
 * Sends one allowlisted event. Silent no-op when analytics is unavailable or
 * disabled. Never throws into UI code.
 */
export function track(name: string, params?: Record<string, unknown>): void {
  if (Platform.OS !== "android") return;
  if (!state.enabled) return;

  const clean = sanitizeEvent(name, params);
  if (!clean) return;

  try {
    native?.logEvent(clean.name, clean.params);
  } catch {
    /* never let telemetry throw into UI code */
  }
}

// ---------------------------------------------------------------------------
// Typed helpers — the only call sites the rest of the app should use
// ---------------------------------------------------------------------------

export function trackSearch(engine: string): void {
  track("browser_search", { engine });
}

/**
 * Emitted at most once per app session, the first time AI content is hidden.
 * This measures "sessions where AI was hidden", not raw element counts — the
 * on-device counter in AppContext tracks the per-element number locally.
 */
let aiHiddenThisSession = false;
export function trackAiHidden(): void {
  if (aiHiddenThisSession) return;
  aiHiddenThisSession = true;
  track("ai_block_hidden");
}

export function trackPaired(): void {
  track("hwb_link_paired");
}

export function trackPairFailed(reason: string): void {
  track("hwb_link_pair_failed", { reason });
}

export function trackTransfer(input: {
  direction: "in" | "out";
  ok: boolean;
  cancelled?: boolean;
  size: number;
  mimeType?: string | null;
}): void {
  track("hwb_link_transfer", {
    direction: input.direction,
    result: input.ok ? "ok" : input.cancelled ? "cancelled" : "failed",
    size_bucket: sizeBucket(input.size),
    mime_type: undefined, // explicitly never sent; only the coarse group below
    mime_group: mimeGroup(input.mimeType),
  });
}

export type Feature =
  | "tabs"
  | "bookmarks"
  | "history"
  | "vault"
  | "firewall"
  | "scanner"
  | "downloads"
  | "research"
  | "hwb_link"
  | "settings"
  | "privacy";

/** Feature adoption. Enum only — no screen titles, no route params. */
export function trackFeature(feature: Feature): void {
  track("feature_used", { feature });
}

export type ErrorArea = "browser" | "hwb_link" | "downloads" | "vault" | "settings" | "startup";
export type ErrorKind = "network" | "timeout" | "permission" | "parse" | "crypto" | "storage" | "unknown";

/**
 * Coarse user-visible failure signal. Deliberately carries no message, no stack
 * trace, no URL and no identifier — a failure taxonomy, not a crash report.
 * Crash reporting would be a separate system with its own disclosure.
 */
export function trackError(area: ErrorArea, kind: ErrorKind): void {
  track("error_shown", { area, kind });
}
