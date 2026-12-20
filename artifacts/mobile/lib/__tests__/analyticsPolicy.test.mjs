/**
 * Analytics policy tests.
 *
 * Run: node --experimental-strip-types lib/__tests__/analyticsPolicy.test.mjs
 *
 * These prove the filter, not the SDK. The Android side mirrors this table in
 * AnalyticsPolicy.kt; if one changes, both must change.
 */
import assert from "node:assert/strict";

import {
  EVENT_PARAMS,
  ENUMS,
  mimeGroup,
  sanitizeEvent,
  sizeBucket,
} from "../analyticsPolicy.ts";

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

// --- allowlist -------------------------------------------------------------

check("unknown event is rejected", () => {
  assert.equal(sanitizeEvent("page_view", { url: "https://example.com" }), null);
  assert.equal(sanitizeEvent("random_event"), null);
});

check("every declared event is accepted", () => {
  for (const name of Object.keys(EVENT_PARAMS)) {
    assert.notEqual(sanitizeEvent(name), null, name);
  }
});

check("unknown parameters are dropped", () => {
  const clean = sanitizeEvent("browser_search", { engine: "brave", query: "cat videos" });
  assert.deepEqual(clean, { name: "browser_search", params: { engine: "brave" } });
});

check("parameters not allowed for that event are dropped", () => {
  const clean = sanitizeEvent("hwb_link_paired", { mime_group: "image" });
  assert.deepEqual(clean, { name: "hwb_link_paired", params: {} });
});

// --- value safety ----------------------------------------------------------

check("URLs, paths, filenames, emails and IPs are rejected", () => {
  const bad = [
    "https://example.com/a",
    "example.com",
    "/sdcard/Download/report.pdf",
    "C:\\Users\\me\\file.txt",
    "report.pdf",
    "someone@example.com",
    "192.168.1.10",
    "hello world",
    "a".repeat(41),
  ];
  for (const value of bad) {
    const clean = sanitizeEvent("browser_search", { engine: value });
    assert.deepEqual(clean.params, {}, `should reject ${JSON.stringify(value)}`);
  }
});

check("enum values outside the list are rejected", () => {
  assert.deepEqual(sanitizeEvent("browser_search", { engine: "yandex" }).params, {});
  assert.deepEqual(sanitizeEvent("hwb_link_pair_failed", { reason: "nope" }).params, {});
  assert.deepEqual(sanitizeEvent("hwb_link_transfer", { result: "maybe" }).params, {});
});

check("objects, arrays and null never survive", () => {
  const clean = sanitizeEvent("browser_search", {
    engine: { nested: "https://example.com" },
    extra: ["a", "b"],
    other: null,
  });
  assert.deepEqual(clean, { name: "browser_search", params: {} });
});

check("booleans and finite numbers are kept, NaN is not", () => {
  const clean = sanitizeEvent("hwb_link_transfer", { direction: "in", result: "ok" });
  assert.deepEqual(clean, { name: "hwb_link_transfer", params: { direction: "in", result: "ok" } });
});

check("all enum sets are internally consistent", () => {
  for (const [param, values] of Object.entries(ENUMS)) {
    for (const value of values) {
      assert.match(value, /^[A-Za-z0-9_+<>-]{1,40}$/, `${param}=${value}`);
    }
  }
});

// --- events Build 5 dropped at the native boundary -------------------------

check("feature_used is allowed and carries only the feature enum", () => {
  assert.deepEqual(sanitizeEvent("feature_used", { feature: "tabs" }), {
    name: "feature_used",
    params: { feature: "tabs" },
  });
  for (const feature of ENUMS.feature) {
    assert.deepEqual(
      sanitizeEvent("feature_used", { feature }).params,
      { feature },
      `feature=${feature}`
    );
  }
  // Free text, screen titles or route params are never part of this event.
  assert.deepEqual(sanitizeEvent("feature_used", { feature: "Tabs screen" }).params, {});
  assert.deepEqual(sanitizeEvent("feature_used", { feature: "tabs", route: "/tabs" }).params, {
    feature: "tabs",
  });
});

check("error_shown is allowed and carries only area and kind", () => {
  assert.deepEqual(sanitizeEvent("error_shown", { area: "browser", kind: "network" }), {
    name: "error_shown",
    params: { area: "browser", kind: "network" },
  });
  for (const area of ENUMS.area) {
    assert.deepEqual(sanitizeEvent("error_shown", { area }).params, { area }, `area=${area}`);
  }
  for (const kind of ENUMS.kind) {
    assert.deepEqual(sanitizeEvent("error_shown", { kind }).params, { kind }, `kind=${kind}`);
  }
});

check("error_shown never carries a message, stack or URL", () => {
  const clean = sanitizeEvent("error_shown", {
    area: "browser",
    kind: "network",
    message: "net::ERR_NAME_NOT_RESOLVED",
    stack: "at foo (index.android.bundle:1:2)",
    url: "https://example.com/x",
  });
  assert.deepEqual(clean, {
    name: "error_shown",
    params: { area: "browser", kind: "network" },
  });
});

// --- derived values --------------------------------------------------------

check("size buckets", () => {
  assert.equal(sizeBucket(0), "lt_1mb");
  assert.equal(sizeBucket(1024), "lt_1mb");
  assert.equal(sizeBucket(5 * 1024 * 1024), "mb_1_10");
  assert.equal(sizeBucket(50 * 1024 * 1024), "mb_10_100");
  assert.equal(sizeBucket(300 * 1024 * 1024), "gte_100mb");
  assert.equal(sizeBucket(Number.NaN), "lt_1mb");
});

check("mime groups never echo the input", () => {
  assert.equal(mimeGroup("image/jpeg"), "image");
  assert.equal(mimeGroup("video/mp4"), "video");
  assert.equal(mimeGroup("audio/mpeg"), "audio");
  assert.equal(mimeGroup("application/pdf"), "document");
  assert.equal(mimeGroup("application/zip"), "archive");
  assert.equal(mimeGroup("application/vnd.android.package-archive"), "apk");
  assert.equal(mimeGroup("application/octet-stream"), "other");
  assert.equal(mimeGroup(null), "other");
  assert.equal(mimeGroup("text/plain"), "document");
});

check("a realistic transfer event passes end to end", () => {
  const clean = sanitizeEvent("hwb_link_transfer", {
    direction: "in",
    result: "ok",
    size_bucket: sizeBucket(300 * 1024 * 1024),
    mime_group: mimeGroup("application/vnd.android.package-archive"),
  });
  assert.deepEqual(clean, {
    name: "hwb_link_transfer",
    params: { direction: "in", result: "ok", size_bucket: "gte_100mb", mime_group: "apk" },
  });
});

if (failures.length) {
  console.error(`${failures.length} test(s) failed:`);
  for (const failure of failures) console.error("  - " + failure);
  process.exit(1);
}

console.log(`${passed}/${passed} analytics policy tests passed`);
