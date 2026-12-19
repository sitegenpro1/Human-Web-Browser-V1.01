/**
 * Persisted user settings: shape, defaults and migration.
 *
 * Only keys that a control actually reads are stored. Two toggles with no
 * consumer at all ("Strict Mode" and "Open in New Tab") were removed; this
 * module is what drops them from data an older build already wrote, so an
 * upgrading install keeps its search engine and theme and loses nothing.
 *
 * Dependency-free so the migration can be unit-tested in plain Node.
 */

export const SEARCH_ENGINES = ["google_web", "duckduckgo", "brave"] as const;
export type SearchEngineSetting = (typeof SEARCH_ENGINES)[number];

export const THEME_MODES = ["dark", "light", "system"] as const;
export type ThemeSetting = (typeof THEME_MODES)[number];

export type UserSettings = {
  defaultSearchEngine: SearchEngineSetting;
  theme: ThemeSetting;
};

export const DEFAULT_SETTINGS: UserSettings = {
  defaultSearchEngine: "google_web",
  theme: "dark",
};

/** Every key this build reads or writes. Anything else is obsolete. */
export const SETTINGS_KEYS = ["defaultSearchEngine", "theme"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds a valid settings object from whatever was persisted.
 *
 * Older builds wrote `strictMode` and `openInNewTab` alongside these keys. They
 * are ignored here rather than merged in, so the obsolete values never reach
 * React state and never get written back.
 */
export function normalizeSettings(raw: unknown): UserSettings {
  const source = isRecord(raw) ? raw : {};
  const engine = SEARCH_ENGINES.includes(source.defaultSearchEngine as SearchEngineSetting)
    ? (source.defaultSearchEngine as SearchEngineSetting)
    : DEFAULT_SETTINGS.defaultSearchEngine;
  const theme = THEME_MODES.includes(source.theme as ThemeSetting)
    ? (source.theme as ThemeSetting)
    : DEFAULT_SETTINGS.theme;
  return { defaultSearchEngine: engine, theme };
}

/**
 * Keys present in a persisted blob that this build no longer knows about.
 * Empty for a clean install, and for anything already migrated.
 */
export function obsoleteSettingKeys(raw: unknown): string[] {
  if (!isRecord(raw)) return [];
  const known: readonly string[] = SETTINGS_KEYS;
  return Object.keys(raw).filter((key) => !known.includes(key));
}
