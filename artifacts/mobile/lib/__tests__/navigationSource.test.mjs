/**
 * Navigation rule tests.
 *
 * Run: node --experimental-strip-types lib/__tests__/navigationSource.test.mjs
 *
 * These pin the two rules that fixed Google pagination. They prove the decision
 * table, not the device behaviour.
 */
import assert from "node:assert/strict";

import { isBenignNavigationAbort, shouldApplySource } from "../navigationSource.ts";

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

// --- source echo -----------------------------------------------------------

check("a WebView-reported URL is never re-applied to source", () => {
  const page2 = "https://www.google.com/search?q=x&udm=14&start=10";
  assert.equal(shouldApplySource(page2, page2), false);
});

check("an externally requested URL is applied", () => {
  const page1 = "https://www.google.com/search?q=x&udm=14";
  const page2 = "https://www.google.com/search?q=x&udm=14&start=10";
  assert.equal(shouldApplySource(page2, page1), true);
});

check("the first navigation is applied when nothing is reported yet", () => {
  assert.equal(shouldApplySource("https://example.com/", null), true);
  assert.equal(shouldApplySource("https://example.com/", undefined), true);
});

check("an empty URL is never applied", () => {
  assert.equal(shouldApplySource("", null), false);
  assert.equal(shouldApplySource("", "https://example.com/"), false);
});

check("URLs that differ only by query are treated as different", () => {
  const a = "https://www.google.com/search?q=x&udm=14&start=0";
  const b = "https://www.google.com/search?q=x&udm=14&start=10";
  assert.equal(shouldApplySource(a, b), true);
  assert.equal(shouldApplySource(b, a), true);
});

// --- abort classification --------------------------------------------------

check("iOS-style cancel code is benign", () => {
  assert.equal(isBenignNavigationAbort({ code: -3, description: "cancelled" }), true);
});

check("Android abort reported as ERROR_UNKNOWN is benign", () => {
  assert.equal(isBenignNavigationAbort({ code: -1, description: "net::ERR_ABORTED" }), true);
  assert.equal(
    isBenignNavigationAbort({ code: -1, description: "net::ERR_ABORTED (-3)" }),
    true
  );
});

check("genuine failures are not benign", () => {
  const real = [
    { code: -2, description: "net::ERR_NAME_NOT_RESOLVED" },
    { code: -6, description: "net::ERR_CONNECTION_REFUSED" },
    { code: -8, description: "net::ERR_TIMED_OUT" },
    { code: -1, description: "net::ERR_FAILED" },
    { code: -1, description: "" },
    { code: -1 },
    {},
  ];
  for (const input of real) {
    assert.equal(
      isBenignNavigationAbort(input),
      false,
      `should be a real failure: ${JSON.stringify(input)}`
    );
  }
});

check("a missing code does not make an abort look benign", () => {
  assert.equal(isBenignNavigationAbort({ description: "Failed to load page" }), false);
});

if (failures.length) {
  console.error(`${failures.length} test(s) failed:`);
  for (const failure of failures) console.error("  - " + failure);
  process.exit(1);
}

console.log(`${passed}/${passed} navigation rule tests passed`);
