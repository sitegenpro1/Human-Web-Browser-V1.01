/**
 * Settings migration tests.
 *
 * Run: node --experimental-strip-types lib/__tests__/settingsSchema.test.mjs
 *
 * These pin the upgrade path for installations that already have the two
 * removed toggles on disk.
 */
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  SETTINGS_KEYS,
  normalizeSettings,
  obsoleteSettingKeys,
} from "../settingsSchema.ts";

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

// --- upgrade from a build that still had the two dead toggles ---------------

const OLD_INSTALL = {
  defaultSearchEngine: "duckduckgo",
  strictMode: true,
  openInNewTab: true,
  theme: "light",
};

check("an old install keeps its engine and theme", () => {
  const settings = normalizeSettings(OLD_INSTALL);
  assert.deepEqual(settings, { defaultSearchEngine: "duckduckgo", theme: "light" });
});

check("an old install does not carry the removed keys into state", () => {
  const settings = normalizeSettings(OLD_INSTALL);
  assert.equal("strictMode" in settings, false);
  assert.equal("openInNewTab" in settings, false);
});

check("the obsolete keys are reported so storage can be rewritten", () => {
  assert.deepEqual(obsoleteSettingKeys(OLD_INSTALL).sort(), ["openInNewTab", "strictMode"]);
});

check("a migrated blob reports nothing obsolete", () => {
  const migrated = normalizeSettings(OLD_INSTALL);
  assert.deepEqual(obsoleteSettingKeys(migrated), []);
});

// --- first launch and damaged storage --------------------------------------

check("missing storage yields the defaults", () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings(undefined), DEFAULT_SETTINGS);
});

check("a non-object blob yields the defaults", () => {
  for (const raw of ["", "oops", 42, [], true]) {
    assert.deepEqual(normalizeSettings(raw), DEFAULT_SETTINGS, `input: ${JSON.stringify(raw)}`);
  }
});

check("an unknown engine or theme falls back per field", () => {
  assert.deepEqual(normalizeSettings({ defaultSearchEngine: "bing", theme: "light" }), {
    defaultSearchEngine: "google_web",
    theme: "light",
  });
  assert.deepEqual(normalizeSettings({ defaultSearchEngine: "brave", theme: "purple" }), {
    defaultSearchEngine: "brave",
    theme: "dark",
  });
});

check("an empty object yields the defaults", () => {
  assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS);
});

// --- schema ----------------------------------------------------------------

check("a fresh settings object has exactly the live keys", () => {
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS).sort(), [...SETTINGS_KEYS].sort());
});

check("every search engine and theme round-trips", () => {
  for (const engine of ["google_web", "duckduckgo", "brave"]) {
    for (const theme of ["dark", "light", "system"]) {
      assert.deepEqual(normalizeSettings({ defaultSearchEngine: engine, theme }), {
        defaultSearchEngine: engine,
        theme,
      });
    }
  }
});

check("normalizeSettings is idempotent", () => {
  const once = normalizeSettings(OLD_INSTALL);
  assert.deepEqual(normalizeSettings(once), once);
});

if (failures.length) {
  console.error(`${failures.length} test(s) failed:`);
  for (const failure of failures) console.error("  - " + failure);
  process.exit(1);
}

console.log(`${passed}/${passed} settings migration tests passed`);
