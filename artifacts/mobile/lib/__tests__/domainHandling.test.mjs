/**
 * Domain handling tests.
 *
 * Run: node --experimental-strip-types lib/__tests__/domainHandling.test.mjs
 *
 * These pin the rules that decide what the app calls a domain, whether a
 * stored entry matches it, and — the one that matters most — that missing
 * reputation data is never treated as a malicious verdict.
 */
import assert from "node:assert/strict";

import {
  canonicalDomain,
  isLikelyUrl,
  normalizeDomain,
  sameDomain,
} from "../normalizeDomain.ts";
import {
  domainVerdict,
  requiresDecision,
} from "../domainVerdict.ts";

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  }
}

// --- one canonical hostname -------------------------------------------------
check("plain host", () => assert.equal(normalizeDomain("example.com"), "example.com"));
check("uppercase and www", () => assert.equal(normalizeDomain("WWW.Example.COM"), "example.com"));
check("trailing root dot", () => assert.equal(normalizeDomain("example.com."), "example.com"));
check("full URL drops path and port", () =>
  assert.equal(normalizeDomain("https://www.example.com:8080/a/b?c=1#d"), "example.com"));
check("internationalised name", () =>
  assert.equal(normalizeDomain("münchen.de"), "xn--mnchen-3ya.de"));
check("localhost with port", () => assert.equal(normalizeDomain("localhost:3000"), "localhost"));
check("IPv4", () => assert.equal(normalizeDomain("192.168.1.1"), "192.168.1.1"));
check("about:blank is not a domain", () => assert.equal(normalizeDomain("about:blank"), null));
check("data: URL is not a domain", () => assert.equal(normalizeDomain("data:text/html,hi"), null));
check("empty input", () => assert.equal(normalizeDomain(""), null));
check("text with spaces is not a domain", () => assert.equal(normalizeDomain("not a url"), null));

// --- stored entries compare through the same form ---------------------------
check("legacy www entry", () => assert.equal(canonicalDomain("www.Example.com"), "example.com"));
check("legacy dot entry", () => assert.equal(canonicalDomain("example.com."), "example.com"));
check("legacy URL entry", () =>
  assert.equal(canonicalDomain("https://example.com/path"), "example.com"));
check("same host, different form", () => assert.equal(sameDomain("www.example.com", "example.com"), true));
check("same host, dot and case", () => assert.equal(sameDomain("Example.com.", "example.com"), true));
check("different hosts", () => assert.equal(sameDomain("example.com", "example.org"), false));
check("subdomain is not the parent", () =>
  assert.equal(sameDomain("sub.example.com", "example.com"), false));
check("empty never matches", () => assert.equal(sameDomain("", ""), false));

// --- URL vs search ----------------------------------------------------------
check("host is a URL", () => assert.equal(isLikelyUrl("example.com"), true));
check("localhost:3000 is a URL", () => assert.equal(isLikelyUrl("localhost:3000"), true));
check("IPv4 is a URL", () => assert.equal(isLikelyUrl("192.168.1.1"), true));
check("IDN is a URL", () => assert.equal(isLikelyUrl("münchen.de"), true));
check("FQDN with dot is a URL", () => assert.equal(isLikelyUrl("example.com."), true));
check("1.5 is a number, not a host", () => assert.equal(isLikelyUrl("1.5"), false));
check("3.14 is a number, not a host", () => assert.equal(isLikelyUrl("3.14"), false));
check("words with a space are a search", () => assert.equal(isLikelyUrl("cat videos"), false));
check("site: query is a search", () => assert.equal(isLikelyUrl("site:gov OR site:edu"), false));

// --- the verdict table ------------------------------------------------------
const rep = (overrides) => ({
  domain: "example.com",
  totalReports: 0,
  uniqueReporterEstimate: 0,
  riskScore: 0,
  tier: "clean",
  categoryCounts: {},
  ...overrides,
});

check("no hostname is invalid", () =>
  assert.equal(domainVerdict({ host: null, isTrusted: false, isUserBlocked: false, reputation: null }), "invalid"));
check("trusted wins", () =>
  assert.equal(
    domainVerdict({ host: "example.com", isTrusted: true, isUserBlocked: false, reputation: rep({ totalReports: 9, tier: "block_strict" }) }),
    "trusted"
  ));
check("user block wins", () =>
  assert.equal(
    domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: true, reputation: null }),
    "user_blocked"
  ));
check("no reputation at all is unknown", () =>
  assert.equal(domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: false, reputation: null }), "unknown"));
check("tier clean with zero reports is unknown, not safe", () =>
  assert.equal(domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: false, reputation: rep({}) }), "unknown"));
check("a tier with zero reports is still unknown", () =>
  assert.equal(
    domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: false, reputation: rep({ tier: "block_strict" }) }),
    "unknown"
  ));
check("strong recorded evidence is malicious", () =>
  assert.equal(
    domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: false, reputation: rep({ totalReports: 80, tier: "block_strict" }) }),
    "known_malicious"
  ));
check("lighter reports are reported, not malicious", () =>
  assert.equal(
    domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: false, reputation: rep({ totalReports: 4, tier: "warn" }) }),
    "reported"
  ));

// --- blocking is only ever for evidence or the user's own list --------------
check("unknown never blocks", () => assert.equal(requiresDecision("unknown"), false));
check("reported never blocks", () => assert.equal(requiresDecision("reported"), false));
check("user block stops the navigation", () => assert.equal(requiresDecision("user_blocked"), true));
check("malicious stops the navigation", () => assert.equal(requiresDecision("known_malicious"), true));

// --- regression: browsing an unknown domain needs no approval ---------------
// This is the reported bug: brave.com, and any site without reports, reached
// the "unknown" state and the app asked the user to approve it. Unknown must
// be a silent, normal load.
check("brave.com is unknown, not blocked", () =>
  assert.equal(
    domainVerdict({ host: "brave.com", isTrusted: false, isUserBlocked: false, reputation: rep({ domain: "brave.com" }) }),
    "unknown"
  ));
check("brave.com needs no decision", () =>
  assert.equal(
    requiresDecision(
      domainVerdict({ host: "brave.com", isTrusted: false, isUserBlocked: false, reputation: null })
    ),
    false
  ));
check("www.brave.com is the same host and needs no decision", () =>
  assert.equal(
    requiresDecision(
      domainVerdict({ host: normalizeDomain("https://www.brave.com"), isTrusted: false, isUserBlocked: false, reputation: null })
    ),
    false
  ));
check("an unknown domain is never reported as clean or safe", () => {
  // The verdict vocabulary has no "clean"/"safe" member: absence of data can
  // only ever be "unknown".
  const verdict = domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: false, reputation: rep({}) });
  assert.equal(verdict, "unknown");
  assert.notEqual(verdict, "trusted");
  assert.notEqual(verdict, "known_malicious");
});
check("every plain site in a browsing session is unknown and free to load", () => {
  const hosts = ["brave.com", "example.com", "news.ycombinator.com", "wikipedia.org"];
  for (const host of hosts) {
    const verdict = domainVerdict({ host, isTrusted: false, isUserBlocked: false, reputation: null });
    assert.equal(verdict, "unknown", host);
    assert.equal(requiresDecision(verdict), false, host);
  }
});

// --- regression: the four states the user asked to be preserved --------------
check("trusted domain loads and is not treated as malicious", () => {
  const verdict = domainVerdict({ host: "example.com", isTrusted: true, isUserBlocked: false, reputation: rep({ totalReports: 90, tier: "block_strict" }) });
  assert.equal(verdict, "trusted");
  assert.equal(requiresDecision(verdict), false);
});
check("reported domain keeps its warning but does not block", () => {
  const verdict = domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: false, reputation: rep({ totalReports: 6, tier: "hide_strict" }) });
  assert.equal(verdict, "reported");
  assert.equal(requiresDecision(verdict), false);
});
check("user-blocked domain stays blocked", () => {
  const verdict = domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: true, reputation: null });
  assert.equal(verdict, "user_blocked");
  assert.equal(requiresDecision(verdict), true);
});
check("malicious domain stays blocked", () => {
  const verdict = domainVerdict({ host: "example.com", isTrusted: false, isUserBlocked: false, reputation: rep({ totalReports: 80, tier: "block_strict" }) });
  assert.equal(verdict, "known_malicious");
  assert.equal(requiresDecision(verdict), true);
});

if (failures.length > 0) {
  console.error(`domain handling: ${passed} passed, ${failures.length} failed`);
  for (const failure of failures) console.error(`  FAIL ${failure}`);
  process.exit(1);
}

console.log(`domain handling: ${passed}/${passed} passed`);
