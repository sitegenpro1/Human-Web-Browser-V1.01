# Release Content Audit

**App:** Human Web Browser (`com.humanwebbrowser.app`) v1.0.0
**Audited APK:** `artifacts/mobile/hwb-received-files.apk` — 92,954,755 bytes,
SHA-256 `F8A689234987148461028E958EA2E98F1DCA894B7EEB1FEC98F537EABD772F07`,
EAS build `e7948841`, commit `83cd503`
**Audit mode:** read-only.
**Cleanup:** applied on branch `feature/release-cleanup`, commits `6fbf969` and
`b6f7e69`.

## Method

Every ZIP entry under 26 MB (dex, `resources.arsc`, Hermes bundle, assets,
manifests) was decompressed and scanned as **UTF-8 and UTF-16LE**. Hermes stores
non-ASCII strings as UTF-16, so a source-only or UTF-8-only check misses them.
The binary `AndroidManifest.xml` string pool was decoded to read the real
permission set. `assets/app.config` was extracted and read.

"Present in APK" below means verified by that scan, not inferred from source.

---

## A. User-facing demo / development content

| # | Path | Line | Finding | Visible | In APK | Action | Status |
|---|---|---|---|---|---|---|---|
| A1 | `artifacts/mobile/app/(tabs)/more.tsx` | 24 | Menu row `"Demo"` → `/demo` | Yes | Yes | Remove | **Done** |
| A2 | `artifacts/mobile/app/demo.tsx` | 1–191 | Full 6-section demo, incl. "Monetization Preview" | Yes | Yes | Remove | **Done** |
| A3 | `artifacts/mobile/app/settings.tsx` | 131–138 | `"Demo Data"` toggle | Yes | Yes | Remove | **Done** |
| A4 | `artifacts/mobile/context/AppContext.tsx` | 50 | `demoDataEnabled: true` | Indirect | Yes | Remove | **Done** |
| A5 | `artifacts/mobile/lib/seedData.ts` | 38–64 | 5 fabricated `.example` reputations | Indirect | Yes | Remove | **Done** |
| A6 | `artifacts/mobile/app/(tabs)/more.tsx` | 25 | `"Waitlist & Pricing"` row | Yes | Yes | Remove | **Done** |
| A7 | `artifacts/mobile/app/waitlist.tsx` | 25–59 | Tiers at `$4/mo`, `$8/mo` with no purchase path | Yes | Yes | Remove | **Done** (design archived) |
| A8 | `artifacts/mobile/app/waitlist.tsx` | 137 | `"Emails stored locally for MVP demo…"` | Yes | Yes | Remove | **Done** |
| A9 | `artifacts/mobile/app/waitlist.tsx` | 109 | `"You're on the list…"` with no list | Yes | Yes | Remove | **Done** |
| A10 | `artifacts/mobile/app/settings.tsx` | 236–246 | "IP Protection" premium modal advertising a private relay that does not exist | Yes | Yes | Remove | **Done** (design archived) |
| A11 | `components/human-bridge/HumanBridgePairingFlow.tsx` | 182 | `"Phase 1 closes the secure session right after pairing… no live session is open yet"` — false since Phase 2 | Yes | Yes | Replace | **Done** |
| A12 | `artifacts/mobile/app/bridge-text.tsx` | 707 | `"Text bridge · stage 1"` | Yes | Yes | Replace | **Done** |
| A13 | same | 709–710 | `"…HumanBridge.html on a PC…"` | Yes | Yes | Replace | **Done** |
| A14 | same | 1063–1064 | `"Stage 1 carries text only. No files, no camera, no QR…"` | Yes | Yes | Replace | **Done** |
| A15 | same | 518 | `"…32 KB Stage 1 limit."` | On error | Yes | Replace | **Done** |
| A16 | `artifacts/mobile/app/about.tsx` | 25, 29 | `"…domain reputation prototype"`, `"…in this MVP"` | Yes | Yes | Replace | **Done** |
| A17 | `artifacts/mobile/app/about.tsx` | 70–77 | Roadmap listing already-shipped work ("Android WebView app", "Research Mode") | Yes | Yes | Replace | **Done** |

## B. Replit / Buildathon provenance

| # | Path | Line | Finding | Visible | In APK | Action | Status |
|---|---|---|---|---|---|---|---|
| B1 | `artifacts/mobile/app/about.tsx` | 88 | `"Built during the Replit 24-hour Buildathon, 2026."` | Yes | Yes | Remove | **Done** |
| B2 | `artifacts/mobile/app/(tabs)/more.tsx` | 208 | `"MVP v1.0 · Replit Buildathon 2026"` | Yes | Yes | Replace | **Done** (`Version 1.0.0`) |
| B3 | `artifacts/mobile/app.json` | 44 | expo-router `origin: "https://replit.com/"` | No | Yes (`assets/app.config`) | Replace | **Done** (key removed) |
| B4 | `artifacts/mobile/app.json` | 83 | `extra.router.origin: "https://replit.com/"` | No | Yes | Replace | **Done** (key removed) |

## C. Placeholder / unfinished content

| # | Finding | Action | Status |
|---|---|---|---|
| C1–C5 | Demo screen marketing, pricing cards, relay modal, unfulfillable "free for life" promise, mixed roadmap | Remove | **Done** |
| C6 | `app/privacy.tsx:29` — "Expo SecureStore / AsyncStorage" library names in a legal document | Replace | **Done** |
| C7 | `app/privacy.tsx:22–25, 42–45` — claimed no location and no third-party services; the app calls Open-Meteo with coordinates, ipify for the IP row, and an optional public STUN server | Replace | **Done** (new "Location" section; three third-party services disclosed) |
| C8 | `assets/images/icon.png` has a baked white background while `adaptive-icon.png` is transparent | Investigate | **Kept** — Android uses the adaptive icon; only the web favicon is affected |
| C9–C10 | Splash and adaptive icon | Keep | **Kept** |

## D. Debug / development-only surfaces

| # | Finding | In APK | Action | Status |
|---|---|---|---|---|
| D1 | `app/bridge-lab.tsx` WebRTC probe lab, reachable as a route | Yes | Remove | **Done** |
| D2 | "Copy diagnostics" button dumping state, ICE pair, DTLS cipher, fingerprints to clipboard | Yes | Remove | **Done** |
| D3 | `"HUMAN BRIDGE STAGE 1 · ANDROID DIAGNOSTICS"` | Yes | Remove | **Done** |
| D4–D5 | `WebRtcProbeHtml.ts`, `WebRtcProbe.html` | Yes | Remove | **Done** |
| D6 | `desktop-{probe,stage1,stage2}-result.json` lab captures (not imported) | No | Remove | **Done** |
| D7 | `expo-dev-client` in `dependencies` → `ExpoDevLauncher` in dex, `SYSTEM_ALERT_WINDOW` in the merged manifest | Yes | Remove | **Done** (package.json) |
| D8 | `webviewDebuggingEnabled={EXPO_PUBLIC_NAV_TRACE === "1"}` | Present, false in this build | Keep gate | **Kept** |
| D9 | `diagnostic` EAS profile | n/a | Keep, never ship | **Kept** |
| D10 | `probeEngine.test.mjs` — test whose subject was removed | n/a | Remove | **Done** |

## E. Private information / secrets

| # | Finding | In APK | Action | Status |
|---|---|---|---|---|
| E1 | **No API keys, tokens, passwords or private keys anywhere in tracked source.** `push-ota.sh` reads `EXPO_TOKEN` from the environment | No | Keep | **Verified** |
| E2 | `artifacts/mockup-sandbox/mockup-log.txt` — dev-machine LAN address | No | Remove | **Done** |
| E3 | `desktop-stage2-result.json` — real Windows user path | No | Remove | **Done** (file removed with D6) |
| E4 | `QrParserTest.kt:23` default fixture used the dev machine's LAN IP | No (test source) | Replace | **Done** (`192.168.0.42`) |
| E5 | `artifacts/mobile/.env.local` — `REACT_NATIVE_PACKAGER_HOSTNAME` | No | Inspect | **Untracked, not in git** |
| E6 | `HumanWebBrowser-v1.0.1.apk` (96.9 MB) tracked at repo root | No | Investigate | **Open** — needs a history rewrite, not a delete |
| E7 | `scripts/push-ota.sh` — hardcoded `/home/runner/...` paths | No | Remove | **Kept** (internal tooling, not shipped) |
| E8 | `assets/expo-root.pem` — public CA for OTA updates | Yes | Keep | **Kept** |

## F. Internal documentation — not in the APK

Replit scaffolding (`.replit`, `.replitignore`, `replit.md`, `replit.nix`,
`.replit-artifact/artifact.toml`), `attached_assets/` (incl. the Buildathon PRD),
`AGENTS.md`, `ARCHITECTURE.md`, `PRODUCT.md`, `docs/*`, `artifacts/mobile/docs/*`,
`components/bridge/README*.md`, `artifacts/mockup-sandbox/`, `artifacts/api-server/`,
root logs, `HumanBridge.html`, and the `.apk` files under `artifacts/mobile/`.

None are packaged. Left in place deliberately: they are the development record for
the next phase.

## G. Legitimate content to preserve

| # | Item | Status |
|---|---|---|
| G1 | Privacy policy screen — corrected, not deleted | **Kept** |
| G2 | Six product principles on About | **Kept** |
| G3 | Privacy disclosures aligned with actual network behaviour | **Corrected** |
| G4 | Icon, adaptive icon, splash | **Kept** |
| G5 | `expo-root.pem`, dexopt profiles, package ID, signing identity | **Untouched** |

---

## APK verification of the cleanup

A production Android JS bundle was exported from the cleaned tree
(`npx expo export --platform android`) and scanned in both encodings:

| String | Before | After |
|---|---|---|
| `Replit` | present | **0** |
| `Buildathon` | present | **0** |
| `MVP v1` | present | **0** |
| `Waitlist & Pricing` | present | **0** |
| `Monetization Preview` | present | **0** |
| `Join the Human Web` | present | **0** |
| `Copy diagnostics` | present | **0** |
| `private relay` | present | **0** |
| `HUMAN BRIDGE STAGE 1` | present | **0** |
| `Demo Data` | present | **0** |
| `Human Bridge` | present | **0** — renamed HWB Link |
| `HWB Link` | present | present (17 strings) |
| `Incoming file` | present | present |
| `File received successfully` | present | present |
| `Saved to Downloads / HWB Link` | present | present |

`app.json` no longer contains any `replit.com` origin, and the generated config is
clean.

## Verification run

| Check | Result |
|---|---|
| `tsc -p tsconfig.json --noEmit` | pass |
| engine tests | 27/27 |
| transfer tests | 11/11 |
| `npx expo config` | resolves, no error |
| `npx expo export --platform android` | succeeds, 1590 modules |
| Bundle string scan | 0 hits for every removed string |
| Kotlin compile | not run in this task (no JDK; requires an EAS build) |

## Release candidate verification

APK `artifacts/mobile/hwb-link-rc1.apk`, EAS build `8a27050f`, commit `98a28b6`.

| Property | Result |
|---|---|
| Size / SHA-256 | 92,880,683 bytes / `C7A465D3AB48A7EBFC06601B66DE73FFAA79BC75E06E6541134D94E74F920191` |
| versionCode / versionName | 2 / 1.0.0 |
| `debuggable` | absent |
| Requested permissions (11) | COARSE+FINE_LOCATION, CAMERA, INTERNET, ACCESS_NETWORK_STATE, READ/WRITE_EXTERNAL_STORAGE (maxSdk 32), USE_BIOMETRIC, USE_FINGERPRINT, VIBRATE, own DYNAMIC_RECEIVER permission |
| `SYSTEM_ALERT_WINDOW` | **not requested** |
| `DUMP` | **not requested** (a library component still names it as the permission callers need, which is inert) |
| `RECORD_AUDIO` | **not requested** |
| `ExpoDevLauncher` in dex | 0 |
| `replit` in `assets/app.config` | absent |
| Bundle strings | 0 for Replit, Buildathon, MVP v1, Waitlist, Monetization, Copy diagnostics, Human Bridge, Demo Data, private relay |
| `HWB Link` in bundle | 18 |
| Functionality strings | Incoming file, File received successfully, Saved to Downloads / HWB Link, Pairing successful all present |

The permission set was read by parsing the binary manifest's `uses-permission`
elements, not by scanning the string pool — the string pool also contains
component-level `android:permission` attributes that are not requests.

## Still open

1. E6 — the 96.9 MB `HumanWebBrowser-v1.0.1.apk` in public git history.
2. No `LICENSE` / Terms of Service file exists in the repo.
3. The Windows companion (`HumanBridge.html`) still carries the old name; the
   mobile rebrand to HWB Link is complete, the PC side is not.
