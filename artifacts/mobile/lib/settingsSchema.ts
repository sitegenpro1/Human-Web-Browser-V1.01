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

/**
 * Whether Brave Search is offered to the user.
 *
 * Brave's endpoint answers this client with an HTTP 429 CAPTCHA
 * (`x-cache: Error from cloudfront`) regardless of cookies, user agent or
 * parameters, so every Brave search from the app failed. It is withdrawn until
 * that is resolved.
 *
 * Nothing else about Brave is removed. `buildSearchUrl`'s `brave` branch,
 * `isBraveSearch`, `withBraveSummaryOff` and the AI-summary script all stay
 * exactly as they are, `brave` stays in SEARCH_ENGINES so the persisted
 * vocabulary needs no migration, and restoring support is this flag returning
 * to true.
 */
export const BRAVE_SEARCH_AVAILABLE: boolean = false;

/** Shown when something still tries to use Brave, or its endpoint is opened. */
export const BRAVE_SEARCH_NOTICE =
  "Brave Search is temporarily unavailable due to a compatibility issue. Please use Google or DuckDuckGo while we work on restoring support.";

export const SEARCH_ENGINE_OPTIONS: ReadonlyArray<{
  value: SearchEngineSetting;
  label: string;
}> = [
  { value: "google_web", label: "Google Web Mode (udm=14)" },
  { value: "duckduckgo", label: "DuckDuckGo" },
  { value: "brave", label: "Brave Search" },
];

/** False only for an engine that is deliberately withdrawn. */
export function isSearchEngineAvailable(engine: SearchEngineSetting): boolean {
  return engine === "brave" ? BRAVE_SEARCH_AVAILABLE : true;
}

/** Engines a picker may show, in display order. */
export const AVAILABLE_SEARCH_ENGINES = SEARCH_ENGINE_OPTIONS.filter((option) =>
  isSearchEngineAvailable(option.value)
).map((option) => option.value);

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
  const stored = SEARCH_ENGINES.includes(source.defaultSearchEngine as SearchEngineSetting)
    ? (source.defaultSearchEngine as SearchEngineSetting)
    : DEFAULT_SETTINGS.defaultSearchEngine;
  // A withdrawn engine is migrated on read rather than merely hidden: an
  // install that had Brave selected moves to the default engine, and every
  // other key (theme here, and the untouched keys in AppContext) survives.
  // This is the same path a backup import takes, so an old export cannot
  // reintroduce it either.
  const engine = isSearchEngineAvailable(stored) ? stored : DEFAULT_SETTINGS.defaultSearchEngine;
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
