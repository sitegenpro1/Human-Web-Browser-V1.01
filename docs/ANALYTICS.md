# Analytics

Firebase Analytics (Google Analytics for Firebase) through a small local Expo
module. No React Native Firebase, no `expo-dev-client`, and no other Firebase
product — no Auth, Firestore, Crashlytics or FCM.

**Firebase project:** `hwb-mobile-analytics`
**Firebase App ID:** `1:772385064311:android:62ea778ab5ba44b5a0cd72`
**Android package:** `com.humanwebbrowser.app`

---

## 1. Consent model

Analytics is **off** until the user says otherwise.

| Stage | Behaviour |
|---|---|
| First launch | SDK initialises disabled (`firebase_analytics_collection_enabled=false` in the module manifest). No events are queued or uploaded. |
| Consent prompt | Shown once, after the stored decision is read. `Allow analytics` / `Not now`. Dismissing without choosing keeps it off — silence is not consent. |
| Allow | `setEnabled(true)` → `setAnalyticsCollectionEnabled(true)`. The Firebase SDK then reports `first_open`, `session_start` and the custom events below. |
| Not now | `setEnabled(false)` → collection disabled. Nothing is sent. |
| Settings › Privacy › Usage analytics | Same decision, any time. Turning it off also calls `resetAnalyticsData()`, which deletes the analytics data already queued on the device. |

The stored key is `hwb_analytics_consent_v1` (`"granted"` / `"denied"`). It is
deliberately separate from app settings so clearing browsing data cannot
silently re-enable tracking.

## 2. Event catalogue

| Event | Parameters | When |
|---|---|---|
| `first_open`, `session_start` | SDK-managed | Native Firebase, after opt-in |
| `onboarding_complete` | — | Once per install, when the consent prompt is answered |
| `browser_search` | `engine` = `google_web` \| `duckduckgo` \| `brave` | A query is submitted (the text is never sent) |
| `ai_block_hidden` | — | At most once per session, when AI content is hidden |
| `hwb_link_paired` | — | Pairing reaches `connected` |
| `hwb_link_pair_failed` | `reason` = `invalid_qr` \| `expired` \| `denied` \| `timeout` \| `network` \| `unknown` | Pairing reports an error |
| `hwb_link_transfer` | `direction` = `in` \| `out`, `result` = `ok` \| `failed` \| `cancelled`, `size_bucket`, `mime_group` | A transfer completes, whichever way it ends |

Derived values:

- `size_bucket`: `lt_1mb`, `mb_1_10`, `mb_10_100`, `gte_100mb`
- `mime_group`: `image`, `video`, `audio`, `document`, `archive`, `apk`, `other`

## 3. What is never sent

URLs, search terms, AI prompts, page content, message text, file names, file
paths, received-file locations, IP addresses, device identifiers, credentials,
or anything typed by the user.

Two independent filters enforce that, and neither trusts the other:

1. `artifacts/mobile/lib/analyticsPolicy.ts` — event allowlist, per-event
   parameter allowlist, enum check, and `^[A-Za-z0-9_+<>-]{1,40}$` on every
   string value (no dots, slashes, colons, spaces or `@`, so domains, paths,
   file names, emails and IPs cannot pass).
2. `modules/hwb-analytics/android/.../AnalyticsPolicy.kt` — the same table and
   the same token rule, applied again before the value reaches `Bundle`.

Unknown events are dropped entirely. Unknown parameters are dropped one by one.
Objects, arrays, functions and null are never forwarded.

`lib/__tests__/analyticsPolicy.test.mjs` proves the filter:

```
cd artifacts/mobile
node --experimental-strip-types lib/__tests__/analyticsPolicy.test.mjs
```

## 4. Build wiring

| Piece | Where |
|---|---|
| Firebase config | `artifacts/mobile/google-services.json` |
| Expo config | `app.json` → `android.googleServicesFile` — Expo copies the JSON to `android/app/` and applies the `com.google.gms:google-services` plugin and classpath during prebuild |
| SDK dependency | `modules/hwb-analytics/android/build.gradle` — `com.google.firebase:firebase-analytics:22.5.0` |
| Native module | `modules/hwb-analytics` (autolinked like `human-bridge-client`) |
| Collection default | `modules/hwb-analytics/android/src/main/AndroidManifest.xml` |

No custom Gradle config plugin is needed: `android.googleServicesFile` makes
Expo do both steps. `artifacts/mobile/android/` stays out of the EAS archive so
prebuild always regenerates it and the app.json value always takes effect.

## 5. Verifying on a device

DebugView (events stream in near real time, ~1s delay):

```bash
# 1. enable debug mode for this app id
adb shell setprop debug.firebase.analytics.app com.humanwebbrowser.app

# 2. install/open the app, answer the consent prompt with Allow
# 3. watch the stream
adb logcat -s FA FA-SVC

# 4. turn debug mode off again when done
adb shell setprop debug.firebase.analytics.app .none.
```

In the Firebase console: **Analytics › DebugView**. Events appear within
seconds of the opt-in and are attributed to the debug device.

Opt-out check: toggle *Usage analytics* off in Settings › Privacy, then confirm
no further events appear in DebugView for that session; toggling back on resumes
them.

Note: `first_open` only appears the first time collection is enabled for that
install. Reinstalling the app is the cleanest way to see it again.

## 6. Not included

- No Firebase Auth, Firestore, Realtime Database, Storage, Crashlytics or FCM.
- No user IDs, no custom user properties, no advertising ID access.
- No automatic screen tracking (Android does not report screens unless the app
  calls `setCurrentScreen`, which it does not — this prevents URL leakage).

## 6a. Proposed additions — awaiting approval

The current event set answers "is the product used and does sharing work". It
does not yet answer "how well does it work". These are the gaps, with the exact
shape proposed. **None of this is implemented**; the consent model does not
change until it is approved.

| Proposal | Why | Shape |
|---|---|---|
| Transfer duration | Distinguish "slow" from "broken" | add param `duration_bucket` to `hwb_link_transfer`: `lt_1s`, `1_5s`, `5_30s`, `30s_2m`, `gt_2m` |
| Failure taxonomy | Know which failures to fix | new event `feature_error` with `feature` (`browser`, `hwb_link`, `storage`, `analytics`) and `code` (`timeout`, `io`, `protocol`, `permission`, `unknown`) |
| AI-blocking volume | Measure whether the core promise is exercised | add param `band` to `ai_block_hidden`: `1`, `2_5`, `6_20`, `gt_20` per session |

Already covered without code: device category, OS version, app version, new vs
returning users, retention and engagement are collected by the SDK itself once
opt-in is granted.

Consent recommendation: **keep the current model**. Analytics is off by default,
asked once, and reversible in Settings — that is stricter than GDPR/UK GDPR
require and works globally without geo-detection. Changing it would lower the bar,
not raise it. If the proposals above are approved, they fit the existing consent
and the existing two-layer filter without modification.

## 7. Advertising ID and the manifest

`firebase-analytics` pulls Play Services measurement, which declares three
advertising-ID permissions in its own manifest:

```
com.google.android.gms.permission.AD_ID
android.permission.ACCESS_ADSERVICES_ATTRIBUTION
android.permission.ACCESS_ADSERVICES_AD_ID
```

This app has no ads and never reads an advertising ID, so
`plugins/withStripUnusedPermissions.js` removes all three from the merged
manifest with `tools:node="remove"`, and the analytics module manifest also sets:

```xml
<meta-data android:name="google_analytics_adid_collection_enabled" android:value="false" />
<meta-data android:name="google_analytics_default_allow_ad_personalization_signals" android:value="false" />
<meta-data android:name="google_analytics_default_allow_ad_user_data" android:value="false" />
```

That keeps the Play data-safety declaration honest: no advertising ID, no ad
personalisation. `WAKE_LOCK` and `ACCESS_NETWORK_STATE` remain — they come from
Firebase and are needed to batch and upload events.
