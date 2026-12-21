/**
 * Navigation rule tests.
 *
 * Run: node --experimental-strip-types lib/__tests__/navigationSource.test.mjs
 *
 * These pin the two rules that fixed Google pagination, plus the Brave
 * AI-summary rule. They prove the decision table, not the device behaviour.
 */
import assert from "node:assert/strict";

import {
  braveQueryFromUrl,
  isBenignNavigationAbort,
  isBraveSearchHost,
  shouldApplySource,
  withBraveSummaryOff,
} from "../navigationSource.ts";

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

// --- Brave AI-summary suppression ------------------------------------------

check("a Brave SERP without summary=0 gets the parameter appended", () => {
  // This is the URL Brave's own "Next page" link produces.
  const next = "https://search.brave.com/search?q=weather&offset=1&spellcheck=0";
  assert.equal(
    withBraveSummaryOff(next),
    "https://search.brave.com/search?q=weather&offset=1&spellcheck=0&summary=0"
  );
});

check("a Brave SERP that already disables the summary is left alone", () => {
  const appUrl = "https://search.brave.com/search?q=weather&summary=0&source=web";
  assert.equal(withBraveSummaryOff(appUrl), null);
  assert.equal(
    withBraveSummaryOff("https://search.brave.com/search?q=x&summary=0"),
    null,
    "summary=0 as the last parameter must also count"
  );
});

check("an explicit summary=1 is flipped rather than duplicated", () => {
  assert.equal(
    withBraveSummaryOff("https://search.brave.com/search?q=x&summary=1"),
    "https://search.brave.com/search?q=x&summary=0"
  );
});

check("summary=0 is not confused with a longer value", () => {
  assert.equal(
    withBraveSummaryOff("https://search.brave.com/search?q=x&summary=0&offset=2"),
    null
  );
  assert.equal(
    withBraveSummaryOff("https://search.brave.com/search?q=x&summary=01"),
    "https://search.brave.com/search?q=x&summary=0"
  );
});

check("Brave's Ask tab keeps its own parameters", () => {
  assert.equal(
    withBraveSummaryOff("https://search.brave.com/search?q=x&source=ask"),
    "https://search.brave.com/search?q=x&source=ask&summary=0"
  );
});

check("other hosts are never rewritten", () => {
  const others = [
    "https://www.google.com/search?q=x&udm=14",
    "https://html.duckduckgo.com/html/?q=x",
    "https://search.brave.com/news?q=x",
    "https://example.com/search?q=x",
  ];
  for (const url of others) {
    assert.equal(withBraveSummaryOff(url), null, `should be untouched: ${url}`);
  }
});

// --- Brave Search endpoint interception -------------------------------------

check("the Brave Search endpoint is recognised in every form", () => {
  const blocked = [
    "https://search.brave.com/search?q=weather",
    "https://search.brave.com/search?q=weather&summary=0&source=web",
    "http://search.brave.com/search?q=x",
    "https://search.brave.com",
    "https://search.brave.com/",
    "https://search.brave.com/news?q=x",
    "https://search.brave.com#top",
  ];
  for (const url of blocked) {
    assert.equal(isBraveSearchHost(url), true, `should be refused: ${url}`);
  }
});

check("brave.com and its other subdomains are ordinary browsing", () => {
  const allowed = [
    "https://brave.com/",
    "https://brave.com/search?q=x",
    "https://www.brave.com/",
    "https://community.brave.com/t/topic",
    "https://brave.com/blog/2026/01/",
    "https://search.brave.com.example.com/search?q=x",
    "https://notsearch.brave.com/",
    "https://example.com/?u=https://search.brave.com/search?q=x",
  ];
  for (const url of allowed) {
    assert.equal(isBraveSearchHost(url), false, `should load normally: ${url}`);
  }
});

check("a query that merely mentions the host is not a navigation", () => {
  assert.equal(isBraveSearchHost("https://search.brave.com 429 captcha"), false);
});

// --- the unavailability screen keeps the query ------------------------------
check("the Brave query is carried over", () => {
  assert.equal(braveQueryFromUrl("https://search.brave.com/search?q=hello+world&summary=0"), "hello world");
  assert.equal(braveQueryFromUrl("https://search.brave.com/search?q=caf%C3%A9%20creme"), "café creme");
});

check("a Brave URL without a query has no query", () => {
  assert.equal(braveQueryFromUrl("https://search.brave.com/"), null);
  assert.equal(braveQueryFromUrl("https://search.brave.com/search?q=%20%20"), null);
});

check("only the Brave Search host yields a query", () => {
  assert.equal(braveQueryFromUrl("https://brave.com/search?q=x"), null);
  assert.equal(braveQueryFromUrl("https://www.brave.com/?q=x"), null);
  assert.equal(braveQueryFromUrl("https://example.com/?q=x"), null);
});

if (failures.length) {
  console.error(`${failures.length} test(s) failed:`);
  for (const failure of failures) console.error("  - " + failure);
  process.exit(1);
}

console.log(`${passed}/${passed} navigation rule tests passed`);
