# Future Backend Architecture

**Status:** planning document only. Nothing in this document is implemented, and no
backend code, schema, endpoint or account exists today.

**Scope:** the commercial layer around Human Web Browser — accounts, purchase,
licensing, device management, release metadata and operations. It does **not** cover
browsing (which stays on-device and direct) or Human Bridge file sharing (which stays
on the local network, device to PC).

---

## 1. Non-goals, stated first

These are constraints, not preferences. Any future design that breaks one of them is
wrong regardless of how convenient it is:

1. **No secrets in the Android APK.** No payment secret key, no webhook signing
   secret, no admin credential, no database credential, no API token with write
   access. The app may hold only a public client identifier and, after login, a
   user-scoped session token with narrow permissions.
2. **Human Bridge never routes through the backend.** File and text transfer is
   PC-to-phone over the local network, over TLS pinned to the PC's certificate. The
   backend must not proxy, relay, log, or broker it. No TURN server, no signal
   server, no session store for transfers.
3. **Browsing is not proxied.** No traffic inspection, no DNS logging, no URL
   collection. The privacy policy already promises this and it must stay true.
4. **No purchase claims inside the app** before the purchase path exists end to end.
   The app may show a price only when that price came from the server.

---

## 2. Platform direction

**Preferred:** Cloudflare Workers as the API and edge platform.

Reasons: anycast edge close to users, a small surface to operate, request-scoped
secrets via bindings rather than files, and a first-class fit for the kind of
traffic this needs (low volume, short requests, webhook receipt, license checks).

**Storage: not yet selected.** Candidates, to be decided during backend planning:

| Need | Candidate | Note |
|---|---|---|
| Relational records (accounts, licenses, devices) | D1 (SQLite at edge) | Good fit for low write volume; check consistency expectations |
| Fast key lookups (license key → license) | Workers KV | Eventually consistent; unsuitable as the only source of truth for activation |
| Per-account serialisation | Durable Objects | Use only if concurrent activation races actually appear |
| Software downloads / release artifacts | R2 | Also the delivery path for the Windows companion |

No choice is made here. The plan is to start with the simplest option that holds
correctness, and add the others only when a real requirement forces it.

---

## 3. Accounts

- Email + password, or email magic-link. Email is the identity.
- Passwords hashed with a modern memory-hard function (Argon2id or scrypt);
  never stored or logged in plaintext.
- Sessions: short-lived access token + rotating refresh token, revocable per device.
- Account deletion must be real and must cascade: licenses revoked, devices
  unbound, PII removed. The in-app "delete my data" path must also delete the
  server account.
- No social login, no advertising identifier, no third-party analytics SDK.

---

## 4. Purchase and entitlement

The commercial model is a **one-time lifetime purchase sold through our own
website**. Not a subscription, not in-app billing.

### 4.1 Flow

```
App (no card fields)      Website (hosted checkout)        Backend
---------------------     ---------------------------      ---------------------------
"Continue to checkout" ──▶ select product, pay ──────────▶ payment webhook
                                                                  │ verify signature
                                                                  │ verify amount + currency
                                                                  │ idempotency by event id
                                                                  ▼
                                                          create entitlement
                                                          issue license key
                                                          (retry-safe)
App polls / entitlement ◀──────────────────────────────── licence status: active
App activates device ────────────────────────────────────▶ bind device, return token
```

### 4.2 Webhook rules

- Signature verified against the provider's secret, which lives only in the Worker
  secret binding. A failed verification is a 4xx and is never processed.
- Amount, currency and product are re-checked against the expected order. A webhook
  is a claim, not proof.
- Every event id is stored and processed once. Duplicate delivery must be a no-op.
- Ordering is not assumed; a "paid" event arriving before "created" must still
  resolve.
- The app never sees the provider's keys and never touches card data. The website
  owns the payment form entirely.

### 4.3 Licensing

- **Activation:** license key + device identifier → device-bound token. Devices are
  identified by an app-generated opaque ID stored in Android Keystore-backed secure
  storage, not by Android ID, IMEI or advertising ID.
- **Device limit:** enforced server-side on activation, not client-side. A limit of
  N means the N+1th activation requires de-authorising an existing device.
- **Revocation:** immediate for refunds, chargebacks, abuse, and account deletion.
  The app must degrade gracefully — a revoked license returns the app to a clearly
  stated limited state, never to a broken one.
- **Renewal:** not applicable to a lifetime purchase. "Renewal" in this system means
  re-issuing a lost license or migrating a license to a new account, and both are
  administrative actions, not a billing cycle.
- **Offline behaviour:** the app must work offline for a reasonable grace period
  using a signed, time-bounded licence assertion cached on the device. A user on a
  plane is not a pirate. The assertion must expire and be revalidated, and expiry
  must not destroy user data.
- **Clock tampering:** grace periods use server time when available and must not be
  extendable indefinitely by changing the device clock.

### 4.4 Anti-abuse, proportionately

Key sharing is the realistic risk for a lifetime licence. The controls are: a device
limit, an activation log visible to the account owner, and the ability to revoke.
Nothing here justifies device fingerprinting, background phone-home, or hardware
attestation in a first version.

---

## 5. Data model sketch

Not final; written to expose the shape and the invariants.

```
account      id, email (unique, lowercased), password_hash, created_at,
             status (active | suspended | deleted), deletion_requested_at
product      id, name, description, price_cents, currency, active
order        id, account_id, product_id, provider, provider_order_id (unique),
             amount_cents, currency, status (pending | paid | refunded | failed),
             created_at
entitlement  id, account_id, product_id, order_id, type (lifetime),
             status (active | revoked), issued_at, revoked_at, revoke_reason
license      id, entitlement_id, key_hash (never the key itself), status,
             max_devices, created_at, revoked_at
device       id, license_id, device_public_id (unique per license),
             label, created_at, last_seen_at, revoked_at
release      id, platform, version_name, version_code, channel, artifact_url,
             sha256, min_supported_version, notes, published_at, status
event        id, kind, provider_event_id (unique), payload_hash, received_at
```

Invariants:

- `license.key_hash` only. The plaintext key is shown once at issue and never
  retrievable.
- `device` uniqueness is per license, so the same phone can hold two licenses.
- `release.artifact_url` points at R2, never at a mutable path.
- `event.provider_event_id` uniqueness is the idempotency guard.

---

## 6. API surface sketch

```
POST /v1/auth/register
POST /v1/auth/login
POST /v1/auth/refresh
POST /v1/auth/logout
GET  /v1/me
DELETE /v1/me

GET  /v1/entitlements                      # licence state for the app
POST /v1/license/activate                  # { devicePublicId, label } → token
POST /v1/license/deactivate                # { deviceId }
GET  /v1/license/devices
POST /v1/license/transfer                  # admin-gated, or account self-service

POST /v1/webhooks/payments                 # signature-verified, idempotent
POST /v1/admin/...                         # dashboard only, separate auth

GET  /v1/releases/latest?platform=android&channel=stable
```

Every authenticated route is scoped to the caller's account. No route accepts an
account id from the request body.

---

## 7. Administration dashboard

Separate application, separate auth, separate deployment. Not a screen in the mobile
app.

- Accounts: search, status, deletion requests, support notes.
- Orders: paid / refunded / failed, with the provider's reference.
- Licenses: issue, revoke, re-issue, transfer, device list with last-seen.
- Releases: upload artifact to R2, set version and minimum supported version, roll
  out to a channel, roll back.
- Operations: recent webhook failures, activation failures, error rates.

Access rules: at least two named admins, MFA mandatory, every mutating action
attributed and logged, no shared credentials. Revoking a license must be possible in
under a minute during an incident.

---

## 8. Release and update management

Two mechanisms exist and must not be confused:

1. **App binary releases** via the Play Store or direct APK download. Version code,
   signing key and artifact hash are managed here. The signing key never leaves its
   custody.
2. **Over-the-air JS updates** (`expo-updates`, already enabled). These can change
   JavaScript only, never native code, and must remain compatible with the installed
   runtime version.

Policy for OTA:

- OTA updates are for fixes, not features.
- Every OTA must be tested against the oldest supported binary for its runtime
  version.
- A server-side kill switch for a bad release is required before the first
  commercial OTA ships.
- `min_supported_version` lets a future binary refuse to run obsolete JS and vice
  versa.

The release endpoint above serves metadata only. Artifact delivery is R2 + CDN, with
a SHA-256 the app verifies before offering an install.

---

## 9. Analytics and monitoring

The product's promise is local-first. Analytics must be consistent with that:

- **Allowed:** aggregate, non-identifying counters (crash-free sessions, version
  adoption, API error rates, activation funnel counts). Server-side where possible.
- **Not allowed:** browsing history, URLs, page content, search queries, keystrokes,
  clipboard content, file names, or anything from Human Bridge sessions.
- **Never** an advertising identifier or cross-app tracking.
- Crash reports: opt-in, scrubbed of URLs and stack data that could contain user
  input, with a clear disclosure in the privacy policy.
- Monitoring: Workers logs and error rates, structured and retained briefly; no
  request bodies of authenticated routes.

Any analytics that ships must be reflected in `app/privacy.tsx` before release, not
after.

---

## 10. IP privacy / relay capability — planned research

A private relay or virtual-IP capability is **planned research**, not an existing
feature. It is a separate architectural task from everything above.

Facts to establish before anything is promised:

- Whether the capability is delivered by our own relay, a third-party proxy, or a
  VPN-style tunnel. These are different products with different legal and abuse
  postures.
- What Cloudflare Workers can and cannot do here. A Worker is request-scoped
  compute at the edge; it is not a general-purpose egress proxy for arbitrary
  device traffic, and it is not a VPN endpoint. Any assumption that Workers alone
  supplies a relay must be tested, not assumed.
- What the relay operator can see (destination, timing, volume), what is logged,
  and for how long.
- Abuse handling: an open relay is a liability.
- Cost model at real traffic volumes.

Until that work is done, the app must not claim the capability, and the archived
IP Protection UI (`docs/design-reference/IP_PROTECTION_UI_REFERENCE.md`) must stay
archived.

---

## 11. Explicitly not started

- No Worker, no route, no database, no schema, no migration.
- No payment provider selected, no price set, no checkout page.
- No account system, no login screen, no token storage.
- No admin dashboard.
- No release endpoint.
- No analytics SDK or endpoint.

The Android app in this repository remains fully local-first and functional with no
backend at all. That is the current shipped state and it is intentional.
