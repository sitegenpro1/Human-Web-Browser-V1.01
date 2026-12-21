/**
 * Consent-policy tests.
 *
 * Run: node --experimental-strip-types lib/__tests__/analyticsConsent.test.mjs
 *
 * These pin the default-on / opt-in decision table and, importantly, the
 * conservative fallbacks: an unknown or unparseable region must never result in
 * collection being switched on.
 */
import assert from "node:assert/strict";

import {
  OPT_IN_REGIONS,
  policyDescription,
  readRegion,
  resolvePolicy,
} from "../analyticsConsent.ts";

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

// --- decision table --------------------------------------------------------

check("explicit denial always wins, even in a permissive region", () => {
  const state = resolvePolicy("denied", "US");
  assert.equal(state.enabled, false);
  assert.equal(state.requiresOptIn, false);
  assert.equal(state.reason, "denied");
});

check("explicit grant always wins, even in a consent region", () => {
  const state = resolvePolicy("granted", "DE");
  assert.equal(state.enabled, true);
  assert.equal(state.requiresOptIn, false);
  assert.equal(state.reason, "granted");
});

check("no decision outside the consent regions is on by default", () => {
  for (const region of ["US", "CA", "AU", "JP", "BR", "IN", "ZA", "SG", "MX", "PK", "BD", "AE", "SA", "NG", "KE", "ID", "MY", "PH", "TR", "EG"]) {
    const state = resolvePolicy(null, region);
    assert.equal(state.enabled, true, region);
    assert.equal(state.requiresOptIn, false, region);
    assert.equal(state.reason, "default_on", region);
  }
});

check("no decision inside the consent regions requires opt-in", () => {
  const consentRegions = ["DE", "FR", "IE", "IT", "ES", "NL", "PL", "SE", "NO", "IS", "LI", "GB", "CH"];
  for (const region of consentRegions) {
    const state = resolvePolicy(null, region);
    assert.equal(state.enabled, false, region);
    assert.equal(state.requiresOptIn, true, region);
    assert.equal(state.reason, "opt_in_region", region);
  }
});

check("an unknown region is treated like a consent region", () => {
  for (const region of [null, undefined, ""]) {
    const state = resolvePolicy(null, region);
    assert.equal(state.enabled, false);
    assert.equal(state.requiresOptIn, true);
    assert.equal(state.reason, "unknown_region");
  }
});

check("region matching is case-insensitive", () => {
  assert.equal(resolvePolicy(null, "de").requiresOptIn, true);
  assert.equal(resolvePolicy(null, "us").enabled, true);
});

check("the consent region set covers the EU 27, EEA, UK and CH", () => {
  const eu27 = [
    "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR",
    "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK",
    "SI", "ES", "SE",
  ];
  for (const region of [...eu27, "IS", "LI", "NO", "GB", "CH"]) {
    assert.ok(OPT_IN_REGIONS.has(region), `${region} must require opt-in`);
  }
});

// --- locale parsing --------------------------------------------------------

check("region subtag is extracted from common locale shapes", () => {
  assert.deepEqual(readRegion("en-GB"), { region: "GB", source: "locale" });
  assert.deepEqual(readRegion("de-DE"), { region: "DE", source: "locale" });
  assert.deepEqual(readRegion("en_US"), { region: "US", source: "locale" });
  assert.deepEqual(readRegion("zh-Hant-TW"), { region: "TW", source: "locale" });
  assert.deepEqual(readRegion("pt-BR"), { region: "BR", source: "locale" });
});

check("a locale without a region yields unknown, never a guess", () => {
  for (const locale of ["en", "de", "", "C", "xx"]) {
    const result = readRegion(locale);
    assert.equal(result.region, null, String(locale));
    assert.equal(result.source, "unknown", String(locale));
  }
});

check("a locale-derived region decides the policy end to end", () => {
  assert.equal(resolvePolicy(null, readRegion("en-GB").region).requiresOptIn, true);
  assert.equal(resolvePolicy(null, readRegion("en-US").region).enabled, true);
  assert.equal(resolvePolicy(null, readRegion("en").region).enabled, false);
});

// --- copy ------------------------------------------------------------------

check("every policy reason has user-facing copy", () => {
  const states = [
    resolvePolicy("denied", "US"),
    resolvePolicy("granted", "DE"),
    resolvePolicy(null, "US"),
    resolvePolicy(null, "DE"),
    resolvePolicy(null, null),
  ];
  for (const state of states) {
    const text = policyDescription(state);
    assert.equal(typeof text, "string");
    assert.ok(text.length > 10, state.reason);
  }
});

if (failures.length) {
  console.error(`${failures.length} test(s) failed:`);
  for (const failure of failures) console.error("  - " + failure);
  process.exit(1);
}

console.log(`${passed}/${passed} consent policy tests passed`);
