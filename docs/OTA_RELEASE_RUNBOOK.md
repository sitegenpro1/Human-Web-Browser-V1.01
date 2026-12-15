# OTA Release Runbook

Everything about shipping JavaScript/UI updates through EAS Update, and the
honest limits of what OTA can and cannot change.

---

## 1. Current configuration

| Setting | Value |
|---|---|
| `expo-updates` | `~58.0.22` |
| `updates.url` | `https://u.expo.dev/6385b510-7894-4821-a38e-21a352e2ab8a` |
| `updates.enabled` | `true` |
| `updates.checkAutomatically` | `ON_LOAD` — check on launch, download in the background |
| `updates.fallbackToCacheTimeout` | `0` — never block the first frame waiting for an update |
| `runtimeVersion` | `{ "policy": "nativeVersion" }` |
| Resolved runtime for this release | **`1.0.0(5)`** (versionName + versionCode) |
| EAS project ID | `6385b510-7894-4821-a38e-21a352e2ab8a` |
| Channels | `production` → branch `production`, `preview` → branch `preview`, `diagnostic` → branch `diagnostic` |
| `EXPO_UPDATES_LAUNCH_WAIT_MS` | `0` |

Lifecycle on a normal launch: the installed bundle starts immediately, the
update check runs in the background, a newer bundle is downloaded and verified,
and it is applied on the **next** launch. Users are never blocked, and a bad
download never affects the running session.

## 2. Why `nativeVersion`

The app ships custom Kotlin modules (`human-bridge-client`, `hwb-analytics`), a
pinned TLS stack, the MediaStore storage layer and Firebase Analytics. Those are
native. A JS bundle that expects a native module the installed APK does not have
would crash on import, so the runtime version must change whenever the native
side changes.

`nativeVersion` resolves to `versionName(versionCode)` — `1.0.0(5)` today. The
practical consequence:

- A new APK (versionCode bumped) automatically gets a new runtime version.
- An OTA published for `1.0.0(5)` can only ever be delivered to APK versionCode
  5. It is structurally impossible for it to reach an older or newer native
  build.
- Trade-off, accepted deliberately: a JS-only fix cannot be delivered to users
  who have not installed the current APK. That is the safe direction to fail.

`fingerprint` would be more precise (it changes only when the native fingerprint
changes), but it requires `@expo/fingerprint` at build time and adds a failure
mode we cannot test before release. `nativeVersion` is chosen for the first
production release; revisit once OTA has been exercised.

## 3. Channels

| Channel | Branch | Purpose |
|---|---|---|
| `production` | `production` | Real users. Only explicit, tested releases. |
| `preview` | `preview` | Staging. Test updates here first, using the `preview` build profile APK. |
| `diagnostic` | `diagnostic` | Debug/diagnostic builds only. Never publish here for users. |

Nothing is published automatically. A push to `master` or any branch does not
publish an update; `eas update` is the only path, and it is run by hand.

## 4. What OTA can change

**Yes, via EAS Update:**
- Screens, layouts, copy, colours, icons inside React components
- Browser logic, search routing, AI-blocking selectors
- Feature flags and entitlement presentation (once the backend exists)
- Bug fixes that live in TypeScript/JS
- Analytics event wiring (not the SDK itself)

**No — these require a new APK:**
- New or changed Kotlin/Java code, Expo modules, native libraries
- New Android permissions or manifest components
- Firebase SDK changes, Play Services changes
- A `VPNService` (Virtual IP / relay) — a new service, permission and manifest
  entry
- App icon, splash, app name, package id, signing identity
- `versionCode` / `versionName`
- `runtimeVersion` policy itself

If a change touches any item in the second list, ship an APK. There is no
supported way around it, and attempting one produces an app that crashes on
launch for the users who receive the update.

## 5. Publishing a production update

Only after the same build was exercised on `preview`.

```powershell
cd artifacts/mobile

# 1. Confirm the working tree is the code you mean to ship
git status --short
git log --oneline -1

# 2. Confirm the target runtime for this APK
npx expo config --type public | Select-String runtimeVersion
# expect 1.0.0(5) for versionCode 5

# 3. Publish to the staging channel first and test it on a device
npx eas-cli update --branch preview --message "staging: <what changed>"

# 4. After staging passes, publish to production
npx eas-cli update --branch production --message "<version> <what changed>"
```

`eas update` prints the update group id and the runtime version it targets.
Record both. An update published with the wrong runtime version is invisible to
users — harmless, but wasted.

## 6. Verifying an update reached the device

```bash
# device logs show the check, download and apply
adb logcat -s expo-updates ReactNativeJS

# the installed update id, if any
adb shell run-as com.humanwebbrowser.app ls files/ExpoUpdates
```

Or in the app: launch once, close it, launch again — the second launch runs the
downloaded bundle. The update applies on next launch by design.

## 7. Rollback

Automatic: expo-updates keeps the previous bundle and rolls back on its own if
the new one crashes during launch. No action needed.

Manual, in order of preference:

```powershell
cd artifacts/mobile

# 1. Re-publish the last known-good update group to the production branch
npx eas-cli update:list --branch production
npx eas-cli update:republish --group <known-good-group-id> --branch production

# 2. Or issue a rollback for the branch
npx eas-cli update:rollback --branch production

# 3. Emergency: point the channel at a different branch entirely
npx eas-cli channel:edit production --branch <known-good-branch>
```

Rollback takes effect on the next launch check, not instantly — an already
downloaded bad bundle may run once. If that bundle crashes, expo-updates rolls
back automatically before the user sees anything usable.

## 8. Code signing — evaluation

EAS Update code signing lets the app reject any update not signed with your
private key, so a compromised update server or account cannot push code to
users. It is available on the current plan; no upgrade is required.

**Recommendation: enable it, but not in this build.** Enable it as the first
step *after* the first staging OTA has been proven end to end, because it adds a
second signing path that must be validated before it protects anything.

Procedure when enabling:

1. Generate a keypair **outside the repository**:
   `npx expo-updates codesigning:generate --key-output-directory <dir outside repo>`
2. Commit only the public certificate:
   `npx expo-updates codesigning:configure --certificate-input-directory <dir> --key-output-directory <dir>`
   — this writes `updates.codeSigningCertificate` into `app.json`.
3. Store the private key and its password in a password manager and as an EAS
   secret. **Never commit it.** Losing it means shipping a new APK before any
   further OTA can be verified.
4. Rebuild the APK (the certificate is baked into the native config), publish a
   staging update, confirm it applies, then publish production.

## 9. Practical checklist before any production publish

- [ ] APK versionCode and runtime version match the target users
- [ ] Same payload already ran on `preview` without errors
- [ ] `tsc` and the JS tests pass on the exact commit being published
- [ ] No new native dependency, permission or module in the diff
- [ ] `eas update:list --branch production` shows the expected history
- [ ] Rollback path known: last good group id recorded in the release notes
