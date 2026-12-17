# Codemagic build pipeline

API-driven Android builds, replacing the EAS build path. Everything here is
runnable from the terminal with one token; no dashboard clicking per build.

---

## 1. One-time setup (cannot be automated)

Three items require a human with browser access, because they are account-level
authorisations rather than API calls:

| # | Item | Where | Why it cannot be automated |
|---|---|---|---|
| 1 | **Codemagic API token** | Account settings → API token → Show/Create | Token creation is behind web login + 2FA |
| 2 | **GitHub authorisation** | Codemagic → Teams/Integrations → GitHub App → install on `sitegenpro1` | OAuth consent for a private repo |
| 3 | **Release keystore export** | EAS project → Credentials → Android → Download keystore | EAS has no non-interactive export; the key must not be regenerated |

Everything after those three is scripted.

### 1.1 Required secrets

Create one environment group named **`hwb_release`** (Team settings → Shared
secrets, or per-app) and add:

| Variable | Value |
|---|---|
| `CM_KEYSTORE` | base64 of the existing production `.jks` — `[Convert]::ToBase64String([IO.File]::ReadAllBytes("release.jks"))` |
| `CM_KEYSTORE_PASSWORD` | existing keystore password |
| `CM_KEY_ALIAS` | existing key alias |
| `CM_KEY_PASSWORD` | existing key password |
| `EXPECTED_CERT_SHA256` | *optional but recommended* — the cert SHA-256 from the last EAS APK; the build fails on mismatch |

Copy them from EAS, never generate a new keystore. The build machine writes the
keystore to `artifacts/mobile/android/app/release.keystore` at build time; it is
never committed and never printed.

### 1.2 Getting the values out of EAS

```powershell
cd artifacts/mobile
npx eas-cli credentials --platform android
#  → Keystore: Download existing keystore
#  → prints the path, alias and passwords
```

If EAS no longer has the keystore, stop: a replacement changes the signing
identity and every existing install would need a reinstall.

## 2. Quota

Codemagic Free includes a monthly pool of build minutes. **I cannot read the
remaining balance without the token.** Check it once the token exists:

```powershell
$env:CODEMAGIC_API_TOKEN = '<token>'
node scripts/codemagic/cm.mjs apps          # confirms auth works
```

Then read the remaining minutes in Account settings → Billing, or infer usage
from recent builds. Until that is done, the pipeline is configured but
unverified against a live account.

Cost control built into the build:

- One workflow (`android-production`) runs tests, prebuild, build and verification
  in a single job, so a failure does not burn a second machine slot.
- `max_build_duration: 90` caps a runaway build.
- `cache_paths: ~/.pnpm-store` avoids re-downloading the dependency store.
- No automatic triggers: nothing builds on push. A build costs minutes only when
  explicitly started.
- `instance_type: mac_mini_m2` per the brief. Android builds also run on
  `linux_x2`, which consumes fewer minutes — change one line if the macOS pool
  runs low.

## 3. Commands

```powershell
# list registered apps and their ids
node scripts/codemagic/cm.mjs apps

# register this repo if it is not there yet (public URL form; private needs --ssh-key)
node scripts/codemagic/cm.mjs ensure-app --repo https://github.com/sitegenpro1/Human-Web-Browser-V1.01

# private repository: register with a deploy key instead
node scripts/codemagic/cm.mjs ensure-app --ssh-key C:\path\to\deploy_key

# start a production build on a branch
node scripts/codemagic/cm.mjs build --app <appId> --workflow android-production --branch release/v1.0.0

# or on a tag
node scripts/codemagic/cm.mjs build --app <appId> --workflow android-production --tag v1.0.0

# watch it
node scripts/codemagic/cm.mjs status --build <buildId> --wait

# logs for every step
node scripts/codemagic/cm.mjs logs --build <buildId>

# download artifacts and print their SHA-256
node scripts/codemagic/cm.mjs artifacts --build <buildId> --out C:\Users\Admin\Downloads\hwb-builds

# verify a downloaded APK against the verification.txt produced on the build machine
node scripts/codemagic/cm.mjs verify --file C:\Users\Admin\Downloads\hwb-builds\HWB-1.0.0-5.apk
```

`status --wait` exits 0 on success, 3 on failure/cancel, so it can gate a release
script.

## 4. What the build verifies

The `Verify APK identity and hash` step fails the build unless:

- `android/google-services.json` was produced by prebuild
- the package id is exactly `com.humanwebbrowser.app`
- the signing certificate matches `EXPECTED_CERT_SHA256` (when set)
- the release build type no longer references `signingConfigs.debug`

It then writes `artifacts/mobile/build/verification.txt`:

```
commit=…
branch=…
build_id=…
package=com.humanwebbrowser.app
versionName=1.0.0
versionCode=5
cert_sha256=…
apk_sha256=…
apk_bytes=…
```

and a copy of the APK named `HWB-<versionName>-<versionCode>.apk`. Both are
uploaded as build artifacts, so the hash and the identity are recorded by the CI
system itself, not only in this repo.

`scripts/codemagic/patch-android-signing.mjs` is the only thing that touches the
generated Gradle file: it adds a `release` signing config that reads the secrets
from the environment and repoints the release build type at it. It is idempotent
and refuses to continue if the release build type still uses the debug key.

## 5. Why not put the keystore in the repo

The keystore is the app's identity. In the repository it would be copied into
every clone, into CI caches, and into any archive. It is supplied as a base64
secret at build time, decoded to a path that only exists on the build machine,
and excluded from git by the existing `*.keystore` rule.

## 6. Relationship to EAS

EAS remains the OTA update service (`expo-updates`, channel `production`). Only
the APK build moves to Codemagic. The runtime version is `nativeVersion`, so an
APK built by Codemagic gets the same runtime string `1.0.0(5)` as one built by
EAS — the OTA channel does not care which CI produced the binary.

Keep the EAS project credentials as the source of truth for signing. Codemagic
holds a copy; if the keystore is ever rotated, update both.

## 7. Failure modes and what to do

| Symptom | Cause | Action |
|---|---|---|
| `Missing required secret: CM_KEYSTORE` | env group not attached or not filled | add the secret to `hwb_release` |
| `Package id mismatch` | `app.json` package changed | restore `com.humanwebbrowser.app` |
| `Signing identity mismatch` | wrong keystore in `CM_KEYSTORE` | re-export from EAS, do not generate a new one |
| `Release build type still uses the debug keystore` | prebuild template changed | update the anchor regex in `patch-android-signing.mjs` |
| Build exceeds 90 min | Gradle download stalls on a cold cache | re-run; the pnpm cache is warmed |
| `extra fields not permitted` at `environment -> android_sdk` | the key does not exist in the Codemagic schema | the SDK is installed by the `Ensure Android SDK 36` step |
| `This project is configured to use yarn` | the image's corepack shim refuses to activate pnpm | the `Install pnpm` step installs into `~/.pnpm-global` and prepends it to PATH |
| `Cannot find module '/Users/scripts/...'` | a helper was addressed relative to the wrong working directory | helpers are resolved from `${CM_BUILD_DIR}` |

## 8. Proven build

The pipeline was validated end to end on `release/v1.0.0`.

| Field | Value |
|---|---|
| Codemagic build | `6b244ffd31fc09bae70efaa4` |
| Commit | `746fcea001d6f7d6db689d1666371ad47859d6ef` |
| Workflow | `android-production` on `mac_mini_m2` |
| Duration | ~16 min, all 17 steps green |
| Artifact | `HWB-1.0.0-5.apk` |
| versionCode / versionName | `5` / `1.0.0` |
| Certificate SHA-256 | `2B:C8:D1:34:A5:7D:4D:D6:6F:7F:EE:02:65:39:1F:7D:5C:3B:A2:DE:F4:A8:74:E4:98:97:29:62:72:04:6F:63` |
| APK SHA-256 | `4BD4D49E555D833552B26F67BF748169E36323497AE0BBCB505B0801419A4AA` |
| APK size | 93,234,898 bytes |

Post-download checks on the produced file: the manifest carries
`expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY` with
`{"expo-channel-name":"production"}`, `com.google.android.gms.permission.AD_ID`
and the `ACCESS_ADSERVICES_*` permissions are absent, `RECORD_AUDIO` and
`SYSTEM_ALERT_WINDOW` are stripped, no `expo-dev-launcher` classes are present,
and `resources.arsc` contains the expected Firebase application id.

The build-time certificate check is a hard gate: the step fails if
`EXPECTED_CERT_SHA256` is unset or does not match the APK's signer.
