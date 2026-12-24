/**
 * Analytics startup safety + install event.
 *
 * Two blockers were found in the previous revision and this suite pins the fix:
 *
 *   1. Collection was enabled at startup, and a ContentProvider tried to apply
 *      the policy afterwards. The call that applies the policy is the call that
 *      creates the SDK, so the first session already existed, and the provider
 *      could not see a decision stored by an older build (AsyncStorage only).
 *   2. Consent-required regions could therefore collect before consent, and an
 *      explicit opt-out could be overridden by a region default.
 *
 * The fix is fail-closed: the SDK starts disabled, and only the JS policy turns
 * it on. `first_open` is therefore never recorded (and never faked); the app logs
 * `hwb_first_install` instead, once, only after collection is legitimately on,
 * and only for a genuine fresh install.
 *
 * Run: node --experimental-strip-types lib/__tests__/firstInstall.test.mjs
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  planStartup,
  policyDescription,
  policyWhenDecisionUnreadable,
  readRegion,
} from "../analyticsConsent.ts";
import { EVENT_PARAMS, sanitizeEvent } from "../analyticsPolicy.ts";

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

/** Comments describe behaviour; they are not behaviour. Scan code only. */
function stripKotlinComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function stripXmlComments(source) {
  return source.replace(/<!--[\s\S]*?-->/g, "");
}
const OK = (value) => ({ status: "ok", value });
const MISSING = { status: "missing", value: null };
const ERROR = { status: "error", value: null };

// ---------------------------------------------------------------------------
// 1. The six required startup cases.
// ---------------------------------------------------------------------------

check("existing Build 6 user with OFF stays off, even in a default-on region", () => {
  const plan = planStartup(OK("denied"), "PK");
  assert.equal(plan.decision, "denied");
  assert.equal(plan.state.enabled, false);
  assert.equal(plan.state.reason, "denied");
  // Actively re-asserted, and never enabled. The SDK starts disabled anyway, so
  // this only has to make sure a stale "enabled" cannot survive.
  assert.equal(plan.action, "disable");
});

check("existing Build 6 user with ON is enabled after the policy resolves", () => {
  for (const region of ["PK", "DE", "GB", "US", null]) {
    const plan = planStartup(OK("granted"), region);
    assert.equal(plan.decision, "granted", `region ${region}`);
    assert.equal(plan.state.enabled, true, `region ${region}`);
    assert.equal(plan.action, "enable", `region ${region}`);
  }
});

check("fresh Pakistan installation is enabled", () => {
  const plan = planStartup(MISSING, "PK");
  assert.equal(plan.decision, null);
  assert.equal(plan.state.enabled, true);
  assert.equal(plan.state.reason, "default_on");
  assert.equal(plan.action, "enable");
});

check("fresh UK / EEA installation stays off", () => {
  for (const region of ["GB", "UK", "DE", "FR", "NL", "IE", "PL", "CH", "NO", "IS"]) {
    const plan = planStartup(MISSING, region);
    assert.equal(plan.state.enabled, false, `${region} must stay off`);
    assert.equal(plan.state.reason, "opt_in_region", `${region} must be opt_in_region`);
    // The SDK already starts disabled: no need to push it again, which would
    // purge queued data and churn the app instance id on every launch.
    assert.equal(plan.action, "none", `${region} must not touch the SDK`);
  }
});

check("unknown region stays off", () => {
  for (const region of [null, "", "ZZ", "XX", "QQ", "P", "europe"]) {
    const plan = planStartup(MISSING, region);
    assert.equal(plan.state.enabled, false, `${region} must stay off`);
    assert.equal(plan.state.reason, "unknown_region", `${region} must be unknown_region`);
    assert.equal(plan.action, "none", `${region} must not touch the SDK`);
  }
});

check("an unreadable decision fails closed even in a default-on region", () => {
  for (const region of ["PK", "US", "DE", null]) {
    const plan = planStartup(ERROR, region);
    assert.equal(plan.decision, null, `region ${region}`);
    assert.equal(plan.state.enabled, false, `region ${region} must not collect`);
    assert.equal(plan.state.reason, "storage_unavailable", `region ${region}`);
    assert.equal(plan.action, "disable", `region ${region} must be explicitly off`);
  }
});

// ---------------------------------------------------------------------------
// 2. No path enables collection without a decision or a default-on region.
// ---------------------------------------------------------------------------

check("nothing enables collection before the stored decision is known", () => {
  for (const status of ["missing", "error"]) {
    for (const region of ["DE", "GB", "ZZ", null]) {
      const plan = planStartup({ status, value: null }, region);
      assert.notEqual(plan.action, "enable", `${status}/${region} must not enable`);
      assert.equal(plan.state.enabled, false, `${status}/${region} must be off`);
    }
  }
});

check("a malformed stored value is treated as no decision, not as consent", () => {
  for (const value of ["yes", "", 1, true, { decision: "granted" }, ["granted"]]) {
    const plan = planStartup({ status: "ok", value }, "PK");
    assert.equal(plan.decision, null, `${JSON.stringify(value)} must not be a decision`);
    // No decision + default-on region: the region default applies, as documented.
    assert.equal(plan.state.enabled, true);
    assert.equal(plan.state.reason, "default_on");
  }
});

check("the unreadable state has its own Settings description", () => {
  const text = policyDescription(policyWhenDecisionUnreadable("PK"));
  assert.match(text, /could not be read/i);
  assert.ok(!/region requires consent/i.test(text), "a read failure is not a consent-region message");
});

// ---------------------------------------------------------------------------
// 3. Install freshness: an upgrade is never a new install, and never twice.
// ---------------------------------------------------------------------------

const kotlin = readFileSync(
  join(
    root,
    "modules/hwb-analytics/android/src/main/java/expo/modules/hwbanalytics/InstallState.kt"
  ),
  "utf8"
);

check("Kotlin keeps the same freshness and once-only rules", () => {
  assert.match(
    kotlin,
    /firstInstallTime > 0 && firstInstallTime == lastUpdateTime/,
    "freshness must be strict equality of the two PackageManager times"
  );
  assert.match(kotlin, /fresh && !alreadyRecorded/, "the event must be gated on fresh && !recorded");
});

/** JS mirror of InstallState.isFresh, checked against the same table. */
function isFresh(firstInstallTime, lastUpdateTime) {
  return firstInstallTime > 0 && firstInstallTime === lastUpdateTime;
}

check("a first installation is fresh", () => {
  assert.equal(isFresh(1_700_000_000_000, 1_700_000_000_000), true);
});

check("every Build 6 -> Build 7 upgrade is NOT a new install", () => {
  // Installed at some point in the past, updated now.
  assert.equal(isFresh(1_600_000_000_000, 1_700_000_000_000), false);
  assert.equal(isFresh(1_699_999_999_999, 1_700_000_000_000), false);
});

check("a missing timestamp is never fresh", () => {
  assert.equal(isFresh(0, 0), false);
  assert.equal(isFresh(-1, -1), false);
  assert.equal(isFresh(0, 1_700_000_000_000), false);
});

check("the install event is recorded at most once", () => {
  const shouldRecord = (fresh, recorded) => fresh && !recorded;
  assert.equal(shouldRecord(true, false), true);
  assert.equal(shouldRecord(true, true), false);
  assert.equal(shouldRecord(false, false), false);
  assert.equal(shouldRecord(false, true), false);
});

check("the install store is ours, never a Firebase internal", () => {
  const code = stripKotlinComments(kotlin);
  assert.match(code, /hwb_analytics_install_v1/);
  assert.ok(!/firebase/i.test(code), "InstallState must not reference Firebase at all");
  assert.ok(!/google/i.test(code), "InstallState must not reference Google prefs");
  assert.ok(!/getSharedPreferences/.test(code), "InstallState is pure; the module owns the prefs");
});

// ---------------------------------------------------------------------------
// 4. The manifest is fail-closed and has no startup hook.
// ---------------------------------------------------------------------------

const manifest = readFileSync(
  join(root, "modules/hwb-analytics/android/src/main/AndroidManifest.xml"),
  "utf8"
);
const manifestCode = stripXmlComments(manifest);

check("collection is disabled at startup", () => {
  assert.match(
    manifest,
    /firebase_analytics_collection_enabled"\s+android:value="false"/,
    "the SDK must start disabled; the JS policy is the only thing that may enable it"
  );
});

check("no ContentProvider runs before Firebase", () => {
  assert.ok(!/<provider/i.test(manifestCode), "a startup provider must not come back");
  assert.ok(!/initOrder/i.test(manifestCode), "no initOrder: nothing races Firebase");
  assert.ok(!/AnalyticsStartupProvider/i.test(manifestCode));
});

check("advertising ID and ad signals stay disabled", () => {
  for (const flag of [
    "google_analytics_adid_collection_enabled",
    "google_analytics_default_allow_ad_personalization_signals",
    "google_analytics_default_allow_ad_user_data",
  ]) {
    assert.match(manifest, new RegExp(`${flag}"\\s+android:value="false"`), `${flag} must be false`);
  }
});

// ---------------------------------------------------------------------------
// 5. The native module: no decision store, no Firebase internals, no enabling.
// ---------------------------------------------------------------------------

const moduleSource = readFileSync(
  join(
    root,
    "modules/hwb-analytics/android/src/main/java/expo/modules/hwbanalytics/HwbAnalyticsModule.kt"
  ),
  "utf8"
);
const moduleCode = stripKotlinComments(moduleSource);

check("the native decision store and its startup consumer are gone", () => {
  assert.ok(!/recordDecision/.test(moduleCode), "recordDecision must not come back");
  assert.ok(!/StartupPolicy/.test(moduleCode), "StartupPolicy is deleted");
});

check("the module never enables collection by itself", () => {
  assert.match(moduleCode, /setAnalyticsCollectionEnabled\(enabled\)/);
  assert.ok(
    !/setAnalyticsCollectionEnabled\((true|false)\)/.test(moduleCode),
    "collection state must only come from the JS policy, never from a constant"
  );
});

check("no undocumented Firebase preference file is touched", () => {
  for (const pattern of [
    /firebase_analytics_collection_enabled/,
    /google_analytics_collection/,
    /"com\.google\.firebase/,
    /"com\.google\.android\.gms/,
    /play-services/,
  ]) {
    assert.ok(!pattern.test(moduleCode), `module must not reference ${pattern}`);
  }
  // The only SharedPreferences it reads are ours.
  assert.match(moduleCode, /InstallState\.PREFS_NAME/);
});

check("the module exposes the install-event methods", () => {
  assert.match(moduleCode, /Function\("shouldRecordFirstInstall"\)/);
  assert.match(moduleCode, /Function\("markInstallRecorded"\)/);
  assert.match(moduleCode, /Function\("setEnabled"\)/);
  assert.match(moduleCode, /Function\("logEvent"\)/);
  assert.ok(
    !moduleCode.includes("isAnalyticsCollectionEnabled"),
    "FirebaseAnalytics has no such getter; do not call it"
  );
});

// ---------------------------------------------------------------------------
// 6. Allowlists: the install event exists, the reserved events do not.
// ---------------------------------------------------------------------------

const policyKotlin = readFileSync(
  join(
    root,
    "modules/hwb-analytics/android/src/main/java/expo/modules/hwbanalytics/AnalyticsPolicy.kt"
  ),
  "utf8"
);

check("hwb_first_install is allowlisted on both sides", () => {
  assert.deepEqual(EVENT_PARAMS.hwb_first_install, []);
  assert.match(policyKotlin, /"hwb_first_install" to emptySet\(\)/);
});

check("reserved events cannot be logged as custom events", () => {
  for (const name of ["first_open", "first_visit", "session_start", "app_exception"]) {
    assert.equal(EVENT_PARAMS[name], undefined, `${name} must not be in the JS allowlist`);
    assert.equal(sanitizeEvent(name, {}), null, `${name} must be rejected by sanitizeEvent`);
    assert.ok(!policyKotlin.includes(`"${name}"`), `${name} must not be in the Kotlin allowlist`);
  }
});

check("the install event carries nothing", () => {
  assert.deepEqual(sanitizeEvent("hwb_first_install", { device_id: "abc", install_time: "1" }), {
    name: "hwb_first_install",
    params: {},
  });
});

check("the rest of the allowlist is intact", () => {
  for (const name of [
    "browser_search",
    "ai_block_hidden",
    "hwb_link_paired",
    "hwb_link_pair_failed",
    "hwb_link_transfer",
    "feature_used",
    "error_shown",
  ]) {
    assert.ok(EVENT_PARAMS[name], `${name} must stay in the JS allowlist`);
    assert.ok(policyKotlin.includes(`"${name}" to`), `${name} must stay in the Kotlin allowlist`);
  }
});

// ---------------------------------------------------------------------------
// 7. The JS layer never fakes first_open and records the install event last.
// ---------------------------------------------------------------------------

const analyticsTs = readFileSync(join(root, "lib/analytics.ts"), "utf8");

check("first_open is never logged from JS", () => {
  // Quoted strings only: the documentation mentions the name in backticks.
  assert.ok(!/["']first_open["']/.test(analyticsTs), "first_open must never be passed to logEvent");
});

check("the JS layer no longer writes a native decision", () => {
  assert.ok(!/recordDecision|recordNativePolicy/.test(analyticsTs));
});

check("the install event is recorded only after collection is enabled", () => {
  assert.match(
    analyticsTs,
    /applyToSdk\(true\)\)\s*\{\s*maybeRecordFirstInstall\(\);/,
    "the install event must sit inside the successful-enable branch"
  );
  assert.match(analyticsTs, /mod\.logEvent\(clean\.name, clean\.params\) !== true\) return;/);
  assert.match(analyticsTs, /markInstallRecorded\?\.\(\)/);
});

check("the legacy consent key is still the one that is read", () => {
  assert.match(analyticsTs, /const CONSENT_KEY = "hwb_analytics_consent_v1"/);
  assert.match(analyticsTs, /safeGetChecked<ConsentDecision>\(CONSENT_KEY\)/);
});

check("region detection is unchanged", () => {
  assert.equal(readRegion("en-GB").region, "GB");
  assert.equal(readRegion("en-PK").region, "PK");
  assert.equal(readRegion("en").region, null);
});

// ---------------------------------------------------------------------------

console.log("");
if (failures.length > 0) {
  console.log(`${failures.length} FAILED, ${passed} passed`);
  process.exit(1);
}
console.log(`startup safety: ${passed}/${passed} passed`);
