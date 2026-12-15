import { Platform } from "react-native";

import native from "@/modules/hwb-analytics";
import { mimeGroup, sanitizeEvent, sizeBucket } from "./analyticsPolicy";
import { safeGet, safeSet } from "./safeStorage";

/**
 * Opt-in analytics.
 *
 * Nothing is collected until the user taps Allow. The consent decision, the
 * event allowlist here and a second identical allowlist in Kotlin
 * (AnalyticsPolicy.kt) are the only things standing between the app and the
 * Firebase SDK, so they are deliberately narrow.
 *
 * What is never sent: URLs, search terms, AI prompts, page content, messages,
 * file names, file paths, IP addresses, credentials, or anything typed by the
 * user. Parameters are short enum tokens only.
 */

export type ConsentDecision = "granted" | "denied";

const CONSENT_KEY = "hwb_analytics_consent_v1";
const ONCE_KEY = "hwb_analytics_once_v1";

export { mimeGroup, sanitizeEvent, sizeBucket };
export type { CleanEvent } from "./analyticsPolicy";

let consent: ConsentDecision | null = null;
let ready = false;

export function isReady(): boolean {
  return ready;
}

export function isGranted(): boolean {
  return consent === "granted";
}

export function currentConsent(): ConsentDecision | null {
  return consent;
}

/** Reads the stored decision and applies it to the SDK. Safe to call twice. */
export async function loadConsent(): Promise<ConsentDecision | null> {
  const stored = await safeGet<ConsentDecision | null>(CONSENT_KEY, null);
  consent = stored === "granted" || stored === "denied" ? stored : null;
  ready = true;

  if (consent === "granted") {
    try {
      native?.setEnabled(true);
    } catch {
      /* analytics is optional */
    }
    await fireOnboardingComplete();
  } else if (consent === "denied") {
    try {
      native?.setEnabled(false);
    } catch {
      /* ignore */
    }
  }
  return consent;
}

/** Records a decision and switches the SDK accordingly. */
export async function setConsent(decision: ConsentDecision): Promise<void> {
  consent = decision;
  ready = true;
  await safeSet(CONSENT_KEY, decision);

  try {
    // Disabling also purges anything already queued on the device.
    native?.setEnabled(decision === "granted");
  } catch {
    /* ignore */
  }

  if (decision === "granted") {
    await fireOnboardingComplete();
  }
}

/**
 * Sends one allowlisted event. Silent no-op when analytics is unavailable or the
 * user has not opted in.
 */
export function track(name: string, params?: Record<string, unknown>): void {
  if (Platform.OS !== "android") return;
  if (consent !== "granted") return;

  const clean = sanitizeEvent(name, params);
  if (!clean) return;

  try {
    native?.logEvent(clean.name, clean.params);
  } catch {
    /* never let telemetry throw into UI code */
  }
}

/** Fires at most once per install, for events that describe a first-time state. */
async function trackOnce(id: string, name: string, params?: Record<string, unknown>): Promise<void> {
  const fired = await safeGet<string[]>(ONCE_KEY, []);
  if (fired.includes(id)) return;
  await safeSet(ONCE_KEY, [...fired, id]);
  track(name, params);
}

/** The consent prompt is the only first-run flow; answering it completes setup. */
async function fireOnboardingComplete(): Promise<void> {
  await trackOnce("onboarding_complete", "onboarding_complete");
}

// ---------------------------------------------------------------------------
// Typed helpers — the only call sites the rest of the app should use
// ---------------------------------------------------------------------------

export function trackSearch(engine: string): void {
  track("browser_search", { engine });
}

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
    mime_group: mimeGroup(input.mimeType),
  });
}
