import { Platform } from "react-native";

import native from "@/modules/hwb-analytics";
import {
  planStartup,
  policyDescription,
  readRegion,
  resolvePolicy,
  type AnalyticsPolicyState,
  type ConsentDecision,
} from "./analyticsConsent";
import { mimeGroup, sanitizeEvent, sizeBucket } from "./analyticsPolicy";
import { safeGet, safeGetChecked, safeSet } from "./safeStorage";

/**
 * Product analytics, on by default where permitted.
 *
 * Consent model (see lib/analyticsConsent.ts for the policy itself):
 *   - No decision + region does not require consent  -> collection ON
 *   - No decision + region requires consent / unknown -> OFF, non-blocking notice
 *   - "denied"  -> OFF, permanently, until the user turns it back on
 *   - "granted" -> ON
 *   - decision unreadable (storage failure) -> OFF until it can be read
 *
 * Firebase starts DISABLED (firebase_analytics_collection_enabled=false in the
 * module manifest) and nothing here runs before this policy has resolved, so a
 * consent-required region cannot collect before consent and a stored opt-out
 * cannot be overridden. An older build stored the decision in AsyncStorage only,
 * which is exactly where this reads it from — those values are kept, not
 * migrated or rewritten.
 *
 * Consequence, accepted deliberately: Firebase's reserved `first_open` is never
 * recorded. It is written only inside the first session, and that session now
 * always starts disabled; enabling later cannot recreate it. It is never faked.
 * `hwb_first_install` is logged instead, once, only after collection has been
 * legitimately enabled, and only for a genuine fresh install — the native side
 * compares firstInstallTime with lastUpdateTime, so an upgrade from an older
 * build is never counted as a new install.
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
const FIRST_INSTALL_EVENT = "hwb_first_install";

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

/** Applies a decision to the native SDK. Never throws; true only on success. */
function applyToSdk(enabled: boolean): boolean {
  try {
    return native?.setEnabled(enabled) === true;
  } catch {
    return false;
  }
}

/**
 * Logs the app's install event at most once per installation, and only when the
 * SDK was just enabled successfully.
 *
 * `first_open` is reserved: only Firebase may write it, inside a first session
 * that here always starts disabled, so it is never faked. This is a separate,
 * explicitly named event. The native side owns both the "is this really a new
 * install?" answer and the once-only marker, so a JS bug cannot double-count and
 * an upgrade cannot be mistaken for a fresh install.
 */
function maybeRecordFirstInstall(): void {
  try {
    const mod = native;
    if (!mod) return;
    if (mod.shouldRecordFirstInstall?.() !== true) return;

    const clean = sanitizeEvent(FIRST_INSTALL_EVENT);
    if (!clean) return;

    // Mark it only once the SDK has actually accepted the event, so a failed
    // call is retried on the next launch instead of being lost.
    if (mod.logEvent(clean.name, clean.params) !== true) return;
    mod.markInstallRecorded?.();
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

  // A failed read is NOT "no decision": the stored value might be an explicit
  // opt-out, and an opt-out must never be replaced by a region default. This is
  // also where a decision made by an older build is read from — the same key,
  // in place, untouched.
  const stored = await safeGetChecked<ConsentDecision>(CONSENT_KEY);
  noticeDismissed = (await safeGet<boolean>(NOTICE_DISMISSED_KEY, false)) === true;

  const { region } = readRegion();
  const plan = planStartup(stored, region);
  decision = plan.decision;
  state = plan.state;

  // Collection starts disabled. The plan can only enable (after the policy
  // resolved in favour), disable (opt-out, or an unreadable decision — fail
  // closed), or leave the SDK alone.
  if (plan.action === "disable") {
    applyToSdk(false);
  } else if (plan.action === "enable" && applyToSdk(true)) {
    maybeRecordFirstInstall();
  }

  ready = true;
  initialized = true;
  return state;
}

/** Records an explicit decision and switches collection accordingly. */
export async function setDecision(next: ConsentDecision): Promise<AnalyticsPolicyState> {
  decision = next;
  await safeSet(CONSENT_KEY, next);
  state = resolvePolicy(next, state.region);
  if (state.enabled) {
    if (applyToSdk(true)) maybeRecordFirstInstall();
  } else {
    applyToSdk(false);
  }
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
