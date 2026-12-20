/**
 * JavaScript <-> Kotlin allowlist synchronisation.
 *
 * Run: node --experimental-strip-types lib/__tests__/analyticsAllowlistSync.test.mjs
 *
 * lib/analyticsPolicy.ts and AnalyticsPolicy.kt are two independent filters that
 * must expose exactly the same table. Nothing in the build compared them, so a
 * change to one side could ship while the other silently dropped the event —
 * which is exactly how Build 5 lost `feature_used` and `error_shown`: the JS
 * layer emitted them and the native allowlist refused them.
 *
 * This test parses the Kotlin source and fails on any divergence.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { ENUMS, EVENT_PARAMS, TOKEN } from "../analyticsPolicy.ts";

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

const KOTLIN_PATH = new URL(
  "../../modules/hwb-analytics/android/src/main/java/expo/modules/hwbanalytics/AnalyticsPolicy.kt",
  import.meta.url
);
const kotlin = readFileSync(KOTLIN_PATH, "utf8");

/** Returns the text inside the `mapOf(...)` that follows `marker`. */
function mapOfBlock(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `could not find ${marker}`);
  const open = source.indexOf("mapOf(", start);
  assert.ok(open >= 0, `no mapOf( after ${marker}`);
  let depth = 1;
  let i = open + "mapOf(".length;
  for (; i < source.length && depth > 0; i += 1) {
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")") depth -= 1;
  }
  return source.slice(open + "mapOf(".length, i - 1);
}

/** `"key" to setOf("a", "b")` / `"key" to emptySet()` -> { key: ["a","b"] } */
function parseEntries(text) {
  const out = {};
  const entry = /"([A-Za-z0-9_]+)"\s+to\s+(emptySet\(\)|setOf\(([\s\S]*?)\))/g;
  let match;
  while ((match = entry.exec(text)) !== null) {
    out[match[1]] =
      match[2] === "emptySet()"
        ? []
        : [...match[3].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  }
  return out;
}

const kotlinEvents = parseEntries(mapOfBlock(kotlin, "private val EVENTS"));
const kotlinEnums = parseEntries(mapOfBlock(kotlin, "private val ENUMS"));
const maxString = Number((kotlin.match(/const val MAX_STRING\s*=\s*(\d+)/) || [])[1]);
const kotlinToken = (kotlin.match(/private val TOKEN\s*=\s*Regex\("([^"]+)"\)/) || [])[1];

const sorted = (list) => [...list].sort();

// --- the two Build 5 regressions ------------------------------------------

check("Kotlin allows feature_used with the feature enum", () => {
  assert.ok(kotlinEvents.feature_used, "feature_used missing from AnalyticsPolicy.EVENTS");
  assert.deepEqual(kotlinEvents.feature_used, ["feature"]);
});

check("Kotlin allows error_shown with area and kind", () => {
  assert.ok(kotlinEvents.error_shown, "error_shown missing from AnalyticsPolicy.EVENTS");
  assert.deepEqual(sorted(kotlinEvents.error_shown), ["area", "kind"]);
});

check("Kotlin has the enum sets those events need", () => {
  assert.ok(kotlinEnums.feature, "feature enum missing");
  assert.ok(kotlinEnums.area, "area enum missing");
  assert.ok(kotlinEnums.kind, "kind enum missing");
});

// --- table equality --------------------------------------------------------

check("the event lists are identical", () => {
  assert.deepEqual(
    sorted(Object.keys(kotlinEvents)),
    sorted(Object.keys(EVENT_PARAMS)),
    "event names differ between analyticsPolicy.ts and AnalyticsPolicy.kt"
  );
});

check("every event allows exactly the same parameters on both sides", () => {
  for (const name of Object.keys(EVENT_PARAMS)) {
    assert.deepEqual(
      sorted(kotlinEvents[name] ?? []),
      sorted(EVENT_PARAMS[name]),
      `parameters for ${name} differ`
    );
  }
});

check("the enum tables are identical", () => {
  assert.deepEqual(
    sorted(Object.keys(kotlinEnums)),
    sorted(Object.keys(ENUMS)),
    "enum parameter names differ"
  );
  for (const name of Object.keys(ENUMS)) {
    assert.deepEqual(
      sorted(kotlinEnums[name] ?? []),
      sorted(ENUMS[name]),
      `allowed values for ${name} differ`
    );
  }
});

// --- the token rule --------------------------------------------------------

check("both sides use the same length limit", () => {
  assert.equal(maxString, 40, "MAX_STRING must stay in step with the JS TOKEN bound");
  assert.ok(TOKEN.source.endsWith("{1,40}$"), `unexpected JS TOKEN: ${TOKEN.source}`);
});

check("both sides use the same token character class", () => {
  const kotlinResolved = String(kotlinToken).replace("$MAX_STRING", String(maxString));
  assert.equal(
    kotlinResolved,
    TOKEN.source,
    "TOKEN regexes diverged: Kotlin " + kotlinResolved + " vs JS " + TOKEN.source
  );
});

check("the token class still forbids URLs, paths, dots and @", () => {
  const rejects = ["https://example.com", "a/b", "report.pdf", "me@example.com", "hello world"];
  for (const value of rejects) {
    assert.equal(TOKEN.test(value), false, `JS TOKEN should reject ${value}`);
  }
});

// --- events nobody should reintroduce --------------------------------------

check("events dropped from the shipped product stay dropped", () => {
  for (const removed of ["onboarding_complete"]) {
    assert.equal(EVENT_PARAMS[removed], undefined, `${removed} is back in the JS allowlist`);
    assert.equal(kotlinEvents[removed], undefined, `${removed} is back in the Kotlin allowlist`);
  }
});

if (failures.length) {
  console.error(`${failures.length} test(s) failed:`);
  for (const failure of failures) console.error("  - " + failure);
  process.exit(1);
}

console.log(`${passed}/${passed} analytics allowlist sync tests passed`);
