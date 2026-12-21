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
  AVAILABLE_SEARCH_ENGINES,
  BRAVE_SEARCH_AVAILABLE,
  BRAVE_SEARCH_NOTICE,
  DEFAULT_SETTINGS,
  SEARCH_ENGINES,
  SETTINGS_KEYS,
  isSearchEngineAvailable,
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
  // "brave" is a known engine but is withdrawn, so it migrates rather than
  // surviving; the theme is still read normally.
  assert.deepEqual(normalizeSettings({ defaultSearchEngine: "brave", theme: "purple" }), {
    defaultSearchEngine: "google_web",
    theme: "dark",
  });
});

// --- Brave Search withdrawal -----------------------------------------------

check("an install with Brave selected is migrated to the default engine", () => {
  assert.deepEqual(normalizeSettings({ defaultSearchEngine: "brave", theme: "light" }), {
    defaultSearchEngine: "google_web",
    theme: "light",
  });
});

check("the migration keeps every other key untouched", () => {
  const settings = normalizeSettings({
    defaultSearchEngine: "brave",
    theme: "system",
    strictMode: true,
  });
  assert.deepEqual(settings, { defaultSearchEngine: "google_web", theme: "system" });
});

check("a Brave backup import is migrated on the same path", () => {
  const backup = { version: 1, settings: { defaultSearchEngine: "brave", theme: "dark" } };
  assert.deepEqual(normalizeSettings(backup.settings), {
    defaultSearchEngine: "google_web",
    theme: "dark",
  });
});

check("the picker does not offer a withdrawn engine", () => {
  assert.deepEqual(AVAILABLE_SEARCH_ENGINES, ["google_web", "duckduckgo"]);
  assert.equal(AVAILABLE_SEARCH_ENGINES.includes("brave"), BRAVE_SEARCH_AVAILABLE);
});

check("only the withdrawn engine reports itself unavailable", () => {
  assert.equal(isSearchEngineAvailable("brave"), BRAVE_SEARCH_AVAILABLE);
  for (const engine of ["google_web", "duckduckgo"]) {
    assert.equal(isSearchEngineAvailable(engine), true, engine);
  }
});

check("Brave is preserved, not deleted: the vocabulary still knows it", () => {
  // Restoring support is the flag flipping back, so the persisted engine list
  // has to keep understanding "brave" or old installs would be unreadable.
  assert.equal(SEARCH_ENGINES.includes("brave"), true);
});

check("the notice is the agreed wording", () => {
  assert.equal(
    BRAVE_SEARCH_NOTICE,
    "Brave Search is temporarily unavailable due to a compatibility issue. " +
      "Please use Google or DuckDuckGo while we work on restoring support."
  );
});

check("an empty object yields the defaults", () => {
  assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS);
});

// --- schema ----------------------------------------------------------------

check("a fresh settings object has exactly the live keys", () => {
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS).sort(), [...SETTINGS_KEYS].sort());
});

check("every available search engine and theme round-trips", () => {
  for (const engine of AVAILABLE_SEARCH_ENGINES) {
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
