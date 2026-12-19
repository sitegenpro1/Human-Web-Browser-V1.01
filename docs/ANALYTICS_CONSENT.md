# Analytics consent model

Status: implemented on `feat/analytics-default-on`, not published.

## Decision table

`lib/analyticsConsent.ts` is the single source of truth. It is pure and has no
React Native imports, so it runs under plain Node in `lib/__tests__`.

| Stored decision | Region | Collection | Notice shown |
|---|---|---|---|
| `granted` | any | on | no |
| `denied` | any | off | no |
| none | permissive (e.g. US, CA, AU, JP, BR, IN) | **on** | no |
| none | EEA / UK / CH | off | yes, inline, non-blocking |
| none | unknown / unparseable | off | yes, inline, non-blocking |

An unknown region is treated exactly like a consent region. It is never
optimistically treated as permissive.

## Why the region comes from the locale

`readRegion()` parses the region subtag of the device locale (`en-GB` → `GB`).
It does **not** perform an IP geolocation lookup, because that would mean
sending the user's address to a third party in order to decide whether we may
send data about them — the opposite of the intent.

Limitations, stated plainly and in the privacy policy:

- A locale is a device setting, not proof of jurisdiction. A phone bought in
  one country, used while travelling, or set to another region gets that
  region's default.
- `Intl` can return a locale without a region (`en`), which is why the unknown
  branch exists and is conservative.
- The setting is always visible in Settings › Privacy and the user's explicit
  choice overrides the region in both directions.

This module implements a documented default plus a user control. It is not, on
its own, a legal compliance mechanism — age gates, sale/share opt-outs and
retention rules still need review.

## Non-blocking notice

`components/AnalyticsNotice.tsx` renders inline in the new-tab page, between the
search bar and the engine selector. It is not a `Modal`, has no dimming overlay,
does not swallow the back button and does not gate anything. Dismissing it
leaves collection off; silence is never treated as consent.

## Native layer

`modules/hwb-analytics` ships with `firebase_analytics_collection_enabled=false`
in its manifest. The JS layer calls `setEnabled(true)` only after the policy has
been resolved, so a user in a consent region is never collected from before the
decision exists.

`initAnalytics()` never calls `setEnabled(false)`: the native side purges queued
data on disable, and the SDK is already off, so a repeated disable would only
churn the app instance id. An explicit denial still calls it, and therefore
still purges.

Advertising is off at the manifest level and is not touched by this work:
`google_analytics_adid_collection_enabled=false`,
`google_analytics_default_allow_ad_personalization_signals=false`,
`google_analytics_default_allow_ad_user_data=false`, `AD_ID` permission removed.

## Events

Enforced twice — `lib/analyticsPolicy.ts` and `AnalyticsPolicy.kt` — with an
identical table. A value that is not a short `[A-Za-z0-9_+<>-]` token, or not in
the fixed enum for that parameter, is dropped on the device and again in Kotlin.

| Event | Parameters |
|---|---|
| `browser_search` | `engine` |
| `ai_block_hidden` | — (at most once per app session) |
| `hwb_link_paired` | — |
| `hwb_link_pair_failed` | `reason` |
| `hwb_link_transfer` | `direction`, `result`, `size_bucket`, `mime_group` |
| `feature_used` | `feature` |
| `error_shown` | `area`, `kind` |

`feature_used` is emitted from the router pathname in
`components/FeatureTracker.tsx` — one place, so coverage cannot drift when a
screen is refactored. Unmapped routes emit nothing; the value sent is always an
enum token, never the path.

`error_shown` is currently emitted for download failures only, classified into
`permission` / `storage` / `timeout` / `network` / `unknown`. The error message
stays on the device.

`onboarding_complete` was removed: it fired on consent grant, so it measured
consent rather than onboarding.

## What Firebase collects without custom code

Sessions, DAU/WAU/MAU, new vs returning, retention, app version, device model,
OS version, language, and approximate country/region that Google derives from
the connection IP on its own servers. We never read, store or transmit an IP.

## Local diagnostics

Operational and security signals stay on the device. There is no remote crash
reporter, and none should be added without its own disclosure — it must not ride
on the product-analytics toggle.

## Not in scope

- **Modified APK detection** needs Play Integrity or server-side signature
  verification against `2B:C8:…:6F:63`. Analytics cannot prove it; a repacked
  APK reports any version code it likes.
- **Paid vs free** needs a billing entitlement source. Firebase has no concept
  of it.

## OTA vs native

| Change | Ships by |
|---|---|
| Default-on policy, notice removal, settings copy, privacy policy | OTA |
| `setEnabled(true)` at startup (already in the module) | OTA |
| `feature_used` / `error_shown` Kotlin allowlist entries | **new APK** |
| `firebase_analytics_collection_enabled` flip | **new APK** |

On the shipped `1.0.0(5)` APK, `AnalyticsPolicy.kt` does not know
`feature_used` or `error_shown`, so `sanitize()` returns null and both events
are dropped by the native filter. They are harmless and start arriving once a
build with the updated Kotlin ships.

## Tests

```
node --experimental-strip-types lib/__tests__/analyticsPolicy.test.mjs
node --experimental-strip-types lib/__tests__/analyticsConsent.test.mjs
```

Device check, once a phone is attached:

```
adb shell pm clear com.humanwebbrowser.app
adb shell setprop debug.firebase.analytics.app com.humanwebbrowser.app
adb install -r HWB-1.0.0-5.apk
adb logcat -s FA-SVC FirebaseAnalytics
```

Expected in a permissive region: no modal, `first_open` then `session_start`,
`feature_used`, `browser_search`; no URL, query or filename in any log line.
Expected in a consent region: no events until Allow is tapped.
