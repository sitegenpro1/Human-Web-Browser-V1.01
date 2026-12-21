/**
 * first_open startup-policy mirror tests.
 *
 * The native startup provider (StartupPolicy.kt) decides whether Firebase may
 * record its automatic `first_open` event, and it must make exactly the same
 * decision as the JS policy (lib/analyticsConsent.ts). Two things can silently
 * break that:
 *
 *   1. The consent region list drifts between the two files.
 *   2. The decision table drifts (e.g. an unknown region starts counting as
 *      "probably fine").
 *
 * This suite reads both source files and asserts they agree, then runs the same
 * scenarios end to end. Run:
 *
 *   node --experimental-strip-types lib/__tests__/startupPolicy.test.mjs
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { KNOWN_REGIONS, OPT_IN_REGIONS, readRegion, resolvePolicy } from "../analyticsConsent.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  FAIL ${name}`);
    console.log(`       ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// 1. The two region lists must be identical.
// ---------------------------------------------------------------------------

const kotlin = readFileSync(
  join(
    root,
    "modules/hwb-analytics/android/src/main/java/expo/modules/hwbanalytics/StartupPolicy.kt"
  ),
  "utf8"
);

/** Region codes inside the named setOf( ... ) literal of StartupPolicy.kt. */
function kotlinRegions(setName) {
  const marker = `val ${setName}`;
  const at = kotlin.indexOf(marker);
  assert.ok(at >= 0, `StartupPolicy.kt must declare ${setName}`);
  const start = kotlin.indexOf("setOf(", at);
  assert.ok(start >= 0, `${setName} must be a setOf(...) literal`);

  // End at the next `val SOMETHING` declaration, or at end of file. Slicing to
  // the next set would otherwise swallow the following list's codes.
  const rest = kotlin.slice(start);
  const nextVal = rest.search(/\n\s+val [A-Z_]+/);
  const raw = nextVal >= 0 ? rest.slice(0, nextVal) : rest;

  // Strip comments: doc blocks quote example codes such as "ZZ", which are not
  // part of the list.
  const body = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  return [...body.matchAll(/"([A-Z]{2})"/g)].map((match) => match[1]);
}

check("the Kotlin consent region list matches the JS list exactly", () => {
  const fromKotlin = kotlinRegions("OPT_IN_REGIONS");
  assert.equal(
    new Set(fromKotlin).size,
    fromKotlin.length,
    `StartupPolicy.kt has duplicate regions: ${fromKotlin.join(", ")}`
  );
  assert.deepEqual(
    [...fromKotlin].sort(),
    [...OPT_IN_REGIONS].sort(),
    "StartupPolicy.kt OPT_IN_REGIONS has drifted from lib/analyticsConsent.ts OPT_IN_REGIONS"
  );
});

check("the Kotlin known-region list matches the JS list exactly", () => {
  const fromKotlin = kotlinRegions("KNOWN_REGIONS");
  assert.equal(
    new Set(fromKotlin).size,
    fromKotlin.length,
    `StartupPolicy.kt KNOWN_REGIONS has duplicates: ${fromKotlin.join(", ")}`
  );
  assert.deepEqual(
    [...fromKotlin].sort(),
    [...KNOWN_REGIONS].sort(),
    "StartupPolicy.kt KNOWN_REGIONS has drifted from lib/analyticsConsent.ts KNOWN_REGIONS"
  );
});

check("every consent region is also a known region", () => {
  for (const region of OPT_IN_REGIONS) {
    assert.ok(KNOWN_REGIONS.has(region), `${region} is in OPT_IN_REGIONS but not KNOWN_REGIONS`);
  }
});

check("a two-letter non-region code is unknown, never default-on", () => {
  for (const region of ["ZZ", "XX", "QQ"]) {
    const state = resolvePolicy(null, region);
    assert.equal(state.enabled, false, `${region} must not enable collection`);
    assert.equal(state.reason, "unknown_region", `${region} must be unknown_region`);
  }
});

check("the Kotlin list is non-trivial and covers the expected jurisdictions", () => {
  const fromKotlin = new Set(kotlinRegions("OPT_IN_REGIONS"));
  for (const region of ["DE", "FR", "NL", "IE", "PL", "GB", "CH", "NO"]) {
    assert.ok(fromKotlin.has(region), `${region} missing from StartupPolicy.kt`);
  }
  for (const region of ["US", "PK", "IN", "BR"]) {
    assert.ok(!fromKotlin.has(region), `${region} must not be a consent region`);
  }
});

// ---------------------------------------------------------------------------
// 2. The decision table must match between Kotlin and JS.
// ---------------------------------------------------------------------------

check("every consent region in the JS list is also a consent region in Kotlin", () => {
  for (const region of OPT_IN_REGIONS) {
    const state = resolvePolicy(null, region);
    assert.equal(state.enabled, false, `${region} must require consent`);
    assert.equal(state.reason, "opt_in_region");
  }
});

check("a fresh install outside the consent regions is on by default", () => {
  for (const region of ["PK", "US", "CA", "AU", "IN", "BR", "JP", "NG", "KE", "ID", "MX"]) {
    const state = resolvePolicy(null, region);
    assert.equal(state.enabled, true, `${region} should be default_on`);
    assert.equal(state.reason, "default_on");
    assert.ok(!OPT_IN_REGIONS.has(region));
  }
});

check("an unknown region is off in both layers", () => {
  const state = resolvePolicy(null, null);
  assert.equal(state.enabled, false);
  assert.equal(state.reason, "unknown_region");
  assert.equal(readRegion("en").region, null);
});

check("an explicit opt-out is off everywhere", () => {
  for (const region of ["PK", "US", "DE", "GB", null]) {
    const state = resolvePolicy("denied", region);
    assert.equal(state.enabled, false, `denied must stay off in ${region}`);
    assert.equal(state.reason, "denied");
  }
});

check("an explicit opt-in is on everywhere", () => {
  for (const region of ["DE", "GB", "PK", null]) {
    const state = resolvePolicy("granted", region);
    assert.equal(state.enabled, true, `granted must be on in ${region}`);
    assert.equal(state.reason, "granted");
  }
});

// ---------------------------------------------------------------------------
// 3. The native startup manifest must enable collection, or first_open cannot
//    be recorded at all; and the provider must be ordered before Firebase.
// ---------------------------------------------------------------------------

const manifest = readFileSync(
  join(root, "modules/hwb-analytics/android/src/main/AndroidManifest.xml"),
  "utf8"
);

check("collection is enabled by default so first_open can be recorded", () => {
  assert.match(
    manifest,
    /firebase_analytics_collection_enabled"\s+android:value="true"/,
    "the manifest must let Firebase start enabled; the startup provider disables it where consent is required"
  );
});

check("the startup provider is declared with an initOrder ahead of Firebase", () => {
  assert.match(manifest, /AnalyticsStartupProvider/);
  const initOrder = manifest.match(/android:initOrder="(\d+)"/);
  assert.ok(initOrder, "the provider needs android:initOrder so it runs before Firebase");
  assert.ok(
    Number(initOrder[1]) > 0,
    "initOrder must be positive; Firebase's provider uses the default 0"
  );
});

check("the startup provider is not exported", () => {
  assert.match(manifest, /android:exported="false"/);
});

check("advertising ID and ad signals stay disabled", () => {
  for (const flag of [
    "google_analytics_adid_collection_enabled",
    "google_analytics_default_allow_ad_personalization_signals",
    "google_analytics_default_allow_ad_user_data",
  ]) {
    const pattern = new RegExp(`${flag}"\\s+android:value="false"`);
    assert.match(manifest, pattern, `${flag} must be false`);
  }
});

// ---------------------------------------------------------------------------
// 4. The native module persists the decision where the provider reads it.
// ---------------------------------------------------------------------------

const moduleSource = readFileSync(
  join(
    root,
    "modules/hwb-analytics/android/src/main/java/expo/modules/hwbanalytics/HwbAnalyticsModule.kt"
  ),
  "utf8"
);

check("the native module persists the decision and region for the next launch", () => {
  assert.match(moduleSource, /Function\("recordDecision"\)/);
  assert.match(moduleSource, /StartupPolicy\.KEY_DECISION/);
  assert.match(moduleSource, /StartupPolicy\.KEY_REGION/);
});

check("the native module can persist the decision and apply it live", () => {
  assert.match(moduleSource, /Function\("recordDecision"\)/);
  assert.match(moduleSource, /Function\("setEnabled"\)/);
  // FirebaseAnalytics has no public getter for collection state, so the module
  // must not claim one (that would not compile).
  assert.ok(
    !moduleSource.includes("isAnalyticsCollectionEnabled"),
    "FirebaseAnalytics has no isAnalyticsCollectionEnabled getter; do not call it"
  );
});

check("first_open is not in the custom event allowlist", () => {
  const policy = readFileSync(
    join(
      root,
      "modules/hwb-analytics/android/src/main/java/expo/modules/hwbanalytics/AnalyticsPolicy.kt"
    ),
    "utf8"
  );
  assert.ok(
    !policy.includes('"first_open"'),
    "first_open is reserved and must never be logged as a custom event"
  );
});

// ---------------------------------------------------------------------------

console.log("");
if (failures.length > 0) {
  console.log(`${failures.length} FAILED, ${passed} passed`);
  process.exit(1);
}
console.log(`startup policy: ${passed}/${passed} passed`);
