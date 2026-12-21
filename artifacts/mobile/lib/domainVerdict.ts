/**
 * The single place that decides what the app thinks of a domain.
 *
 * Reputation here is entirely local: it is computed from community reports this
 * install holds, never from a network service. That means there is no "service
 * unavailable" or "request timed out" state to confuse with a verdict — but
 * there is a much easier mistake to make, and this module exists to prevent it:
 *
 *   "I have no data" is not "this domain is malicious".
 *
 * A domain with no reports is UNKNOWN. Only strong, recorded evidence
 * (the block_strict tier) is KNOWN_MALICIOUS. Callers render those two states
 * very differently, and the tests assert that they can never be confused.
 *
 * Dependency-free so it can be unit-tested in plain Node.
 */

import type { DomainReputation, DomainRiskTier } from "./riskScore";

export type DomainVerdict =
  /** The URL has no usable hostname. Not a domain at all. */
  | "invalid"
  /** The user marked this domain as trusted. */
  | "trusted"
  /** On the user's own blocklist. */
  | "user_blocked"
  /** Strong recorded evidence (block_strict tier). */
  | "known_malicious"
  /** Some community reports, not enough to be malicious. */
  | "reported"
  /** No reports at all. Neutral: absence of data is not evidence. */
  | "unknown";

/** Tiers that count as malicious. Deliberately short. */
export const MALICIOUS_TIERS: readonly DomainRiskTier[] = ["block_strict"];

/** Tiers that are worth a banner but are not a block. */
export const REPORTED_TIERS: readonly DomainRiskTier[] = ["watch", "warn", "hide_strict"];

/**
 * The single domain decision.
 *
 * Unknown domains load normally: nothing here asks the user to approve them.
 * "No safety data" is informational and belongs to the Check screen, where the
 * user asked for a reputation lookup — not to normal browsing.
 */
export function domainVerdict(input: {
  host: string | null;
  isTrusted: boolean;
  isUserBlocked: boolean;
  reputation: DomainReputation | null;
}): DomainVerdict {
  const { host, isTrusted, isUserBlocked, reputation } = input;

  if (!host) return "invalid";
  if (isTrusted) return "trusted";
  if (isUserBlocked) return "user_blocked";

  // A tier alone is not evidence: "clean" means "no reports", which is unknown,
  // not safe and certainly not malicious. Require at least one report.
  if (reputation && reputation.totalReports > 0) {
    if (MALICIOUS_TIERS.includes(reputation.tier)) return "known_malicious";
    if (REPORTED_TIERS.includes(reputation.tier)) return "reported";
  }

  return "unknown";
}

/** States that stop the navigation until the user chooses. */
export function requiresDecision(verdict: DomainVerdict): boolean {
  return verdict === "user_blocked" || verdict === "known_malicious";
}
