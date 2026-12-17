# Production signing setup

Exact, verified steps for moving the existing release key into Codemagic. Nothing
here generates a key, and nothing here prints a secret.

**Current signing identity** (read from the shipped APKs `hwb-analytics.apk` and
`hwb-link-rc1.apk`, APK Signature Scheme v2, 817-byte certificate):

```
SHA-256  2B:C8:D1:34:A5:7D:4D:D6:6F:7F:EE:02:65:39:1F:7D:5C:3B:A2:DE:F4:A8:74:E4:98:97:29:62:72:04:6F:63
SHA-1    B1:D4:63:E1:91:4E:17:43:CA:33:D6:BF:E5:27:13:61:57:B3:E1:3D
```

Every build must produce this same fingerprint. It is the app's identity to
Android: a different certificate means existing installs cannot be updated.

---

## 1. Export the keystore from EAS

EAS holds the key remotely. From the machine that is logged in to the EAS account:

```powershell
cd artifacts/mobile
npx eas-cli credentials --platform android
```

Then:

1. `Keystore: Manage everything needed to build your project`
2. `Download existing keystore`
3. Answer `yes` when asked to download

EAS writes a `.jks` file to the current directory and prints:

- **Keystore password**
- **Key alias**
- **Key password**

Copy all three into a password manager immediately, then move the `.jks` out of
the repository (for example to `C:\Users\Admin\.hwb-secrets\`). It must never be
committed; `*.keystore` and `*.jks` are already ignored, but move it anyway.

Never choose **Generate new keystore** or **Upload keystore** unless you are
deliberately replacing the identity — that would orphan every installed build.

## 2. Confirm the fingerprint matches the installed APK

Two ways, both cheap. Do at least one.

**With keytool** (needs a JDK; any JDK 17+ works):

```powershell
keytool -list -v -keystore C:\Users\Admin\.hwb-secrets\release.jks -alias <ALIAS>
```

Look for the line beginning `SHA256:` and compare it, character for character,
with:

```
2B:C8:D1:34:A5:7D:4D:D6:6F:7F:EE:02:65:39:1F:7D:5C:3B:A2:DE:F4:A8:74:E4:98:97:29:62:72:04:6F:63
```

If it differs, stop — that is not the key that signed the current APK.

**Without keytool:** rely on the build itself. Set `EXPECTED_CERT_SHA256` to the
value above; the `Verify APK identity and hash` step compares the certificate of
the freshly built APK against it and **fails the build** on any mismatch. A build
that passes is proof the identity was preserved.

The fingerprint in this document was extracted directly from the APK's v2
signature block, not from EAS, so the comparison is against the artifact users
actually installed.

## 3. How the secret becomes the signing key — exact chain

Verified against `codemagic.yaml` and `scripts/codemagic/patch-android-signing.mjs`:

```
CM_KEYSTORE (base64 secret, single line)
   │
   │  step "Apply release signing config", cwd = artifacts/mobile
   │  printf '%s' "$CM_KEYSTORE" | openssl base64 -d -A
   ▼
artifacts/mobile/android/app/release.keystore        (exists only on the build machine)
   │
   │  node scripts/codemagic/patch-android-signing.mjs \
   │       android/app/build.gradle "$PWD/android/app/release.keystore"
   ▼
android/app/build.gradle
   signingConfigs {
       release {
           storeFile file("/Users/builder/clone/artifacts/mobile/android/app/release.keystore")
           storePassword System.getenv("CM_KEYSTORE_PASSWORD")
           keyAlias System.getenv("CM_KEY_ALIAS")
           keyPassword System.getenv("CM_KEY_PASSWORD")
       }
   }
   buildTypes.release { signingConfig signingConfigs.release }
   │
   ▼
:app:assembleRelease  →  APK signed with the production key
```

Details that matter:

- `openssl base64 -d -A` rather than `base64 --decode`: flag-compatible on macOS
  and Linux, and `-A` ignores line breaks so a wrapped base64 value still decodes.
- A size guard rejects anything under 1000 bytes, so a truncated or un-base64ed
  secret fails in seconds instead of at signing time.
- The keystore path is passed **as an argument** and written as an absolute path.
  Nothing depends on Gradle's working-directory resolution or on an environment
  variable being inherited by a later step.
- Passwords are never written into `build.gradle`. Gradle reads them from the
  environment at configuration time (`--no-daemon`, so no stale daemon keeps an
  old value).
- The script repoints only the **release** build type; the debug build type is
  left alone. It then asserts that `signingConfigs.debug` is no longer referenced
  by the release build and exits non-zero if it still is.

## 4. Exact secrets in the `hwb_release` group

| Name | Required | Value |
|---|---|---|
| `CM_KEYSTORE` | yes | base64 of the production `.jks`, one line |
| `CM_KEYSTORE_PASSWORD` | yes | keystore password from EAS |
| `CM_KEY_ALIAS` | yes | key alias from EAS |
| `CM_KEY_PASSWORD` | yes | key password from EAS |
| `EXPECTED_CERT_SHA256` | strongly recommended | `2B:C8:D1:...:6F:63` (value above) |

Four are mandatory — the workflow asserts them before it touches Gradle. The
fifth turns a silent identity change into a failed build.

## 5. Configure them without exposing anything

**Create the group** in Codemagic: Team settings → Shared secrets → New group →
name it exactly `hwb_release`. The workflow references that name.

**Base64 the keystore on Windows** without printing it:

```powershell
$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\Users\Admin\.hwb-secrets\release.jks"))
Set-Clipboard -Value $b64
```

Paste into the `CM_KEYSTORE` field, then clear the clipboard
(`Set-Clipboard -Value " "`). Do not echo `$b64`, do not write it to a file, do
not paste it into chat.

**Handling rules:**

- Secrets live only in Codemagic and in your password manager. Not in the repo,
  not in a note, not in chat.
- Mark the secrets as **secure** (Codemagic hides them in logs and does not expose
  them to pull requests).
- The workflow never echoes them; the only size it prints is the decoded byte
  count.
- Keep an offline backup of the `.jks` and the three passwords. If they are lost,
  the app can never be updated again — only re-released under a new identity,
  which means a new install for every user.
- If a secret is ever exposed, rotate the **Codemagic secret**, not the keystore.
  The keystore is the app identity; a leaked password is fixed by changing the
  secret value and, ideally, re-keying the store offline.

## 6. Free allowance only — no path to paid billing

Verified against the account API and the workflow file:

| Property | Evidence |
|---|---|
| Account type | `GET /api/v3/user/teams` → `personal: true`, name `Personal Account` |
| Billing customer | `GET /teams/{id}/customer` → `customer: null` — no payment method exists |
| Paid subscriptions | `GET /teams/{id}/subscriptions` → `[]` |
| Machine | `instance_type: mac_mini_m2` in both workflows; no other machine type is referenced |
| Free pool | 250 macOS M2 minutes/month, resets on the 1st; 0 builds so far |
| Runaway cap | `max_build_duration: 90` |
| Auto-triggers | `triggering.events: []` — nothing builds on push |

With no customer record and no subscription, there is no billing instrument to
charge. When the 250 minutes are exhausted, builds stop rather than bill. Linux
and Windows machines are billable on Codemagic generally, but this project uses
neither: the only `instance_type` lines in `codemagic.yaml` are `mac_mini_m2`.

Do not enable billing, add a card, or change the plan to "make the build work" —
that is the one action that could turn a free build into a charge.
