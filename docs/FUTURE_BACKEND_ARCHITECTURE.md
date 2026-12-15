# Future Backend Architecture

**Status:** planning document only. Nothing in this document is implemented, and no
backend code, schema, endpoint or account exists today.

**Scope:** the commercial layer around Human Web Browser — accounts, subscriptions,
entitlements, device management, release metadata and operations. It does **not** cover
browsing (which stays on-device and direct) or HWB Link file sharing (which stays on
the local network, device to PC).

---

## 1. Non-goals, stated first

These are constraints, not preferences. Any future design that breaks one of them is
wrong regardless of how convenient it is:

1. **No secrets in the Android APK.** No payment secret key, no webhook signing
   secret, no admin credential, no database credential, no API token with write
   access. The app may hold only a public client identifier and, after login, a
   user-scoped session token with narrow permissions.
2. **HWB Link never routes through the backend.** File and text transfer is
   PC-to-phone over the local network, over TLS pinned to the PC's certificate. The
   backend must not proxy, relay, log, or broker it. No TURN server, no signal
   server, no session store for transfers.
3. **Browsing is not proxied.** No traffic inspection, no DNS logging, no URL
   collection. The privacy policy already promises this and it must stay true.
4. **No subscription claims inside the app** before the billing path exists end to end.
   The app may show a price only when that price came from the server.

---

## 2. Platform direction

**Preferred:** Cloudflare Workers as the API and edge platform.

Reasons: anycast edge close to users, a small surface to operate, request-scoped
secrets via bindings rather than files, and a first-class fit for the kind of
traffic this needs (low volume, short requests, webhook receipt, entitlement checks).

**Storage direction:** Cloudflare D1 as the system of record for accounts,
subscriptions, entitlements and device bindings.

| Need | Service | Note |
|---|---|---|
| Accounts, subscriptions, entitlements, devices | **D1 (SQLite at edge)** | Single source of truth; transactions cover activation and webhook idempotency |
| Session/cache lookups | Workers KV | Cache only. Never authoritative for entitlement |
| Per-account serialisation | Durable Objects | Only if concurrent activation races actually appear |
| Windows companion downloads, release artifacts | R2 | Immutable, hash-pinned objects |

D1 is not yet created. Nothing in this repository talks to it.

---

## 3. Accounts

- Email + password, or email magic-link. Email is the identity.
- Passwords hashed with a modern memory-hard function (Argon2id or scrypt);
  never stored or logged in plaintext.
- Sessions: short-lived access token + rotating refresh token, revocable per device.
- Account deletion must be real and must cascade: subscriptions cancelled, devices
  unbound, PII removed. The in-app "delete my data" path must also delete the
  server account.
- No social login, no advertising identifier, no third-party analytics SDK.

---

## 4. Subscription and entitlement

The commercial model is **free core browsing plus a monthly Premium subscription**,
proposed at **$4.99 USD per month**, sold through our own website. Not in-app billing.
No account is required for free browsing; an account exists only for Premium.

Premium benefits are staged and must not be advertised before they ship: the future
Virtual IP / privacy relay, unlimited monthly file sharing through HWB Link, and other
approved features. The **2 GiB per-file** protocol limit is unchanged — it is a
technical cap on a single file, not a monthly quota.

### 4.1 Flow

```
App (no card fields)      Website (hosted checkout)        Backend
---------------------     ---------------------------      ---------------------------
"Continue to checkout" ──▶ choose Premium, pay ──────────▶ subscription webhook
                                                                   │ verify signature
                                                                   │ verify amount + currency
                                                                   │ idempotency by event id
                                                                   ▼
                                                          create/refresh subscription
                                                          (retry-safe)
App polls / entitlement ◀──────────────────────────────── status: active, renews_on
App activates device ────────────────────────────────────▶ bind device, return token
```

### 4.2 Webhook rules

- Signature verified against the provider's secret, which lives only in the Worker
  secret binding. A failed verification is a 4xx and is never processed.
- Amount, currency and product are re-checked against the expected order. A webhook
  is a claim, not proof.
- Every event id is stored and processed once. Duplicate delivery must be a no-op.
  Providers retry aggressively and out of order; this is the single most important
  rule in the system.
- Ordering is not assumed. A `subscription.activated` arriving before
  `subscription.created` must still resolve to one correct account state.
- The full lifecycle must be handled explicitly: `activated`, `renewed`,
  `payment_failed`, `cancelled`, `expired`, `refunded`.
- The app never sees the provider's keys and never touches card data. The website
  owns the payment form entirely.

### 4.3 Entitlement

- **Activation:** subscription status + device identifier → device-bound token.
  Devices are identified by an app-generated opaque ID stored in Android
  Keystore-backed secure storage, not by Android ID, IMEI or advertising ID.
- **Device limit:** enforced server-side on activation, not client-side. A limit of
  N means the N+1th activation requires de-authorising an existing device.
- **Payment failure:** a failed renewal does not delete anything. The account enters
  a grace window, the app shows a payment problem, and Premium features stop at the
  end of the window. Free browsing is never interrupted.
- **Cancellation:** Premium runs to the end of the paid period, then reverts to free.
  Downloaded files, bookmarks and settings are untouched.
- **Revocation:** immediate for refunds, chargebacks, abuse, and account deletion.
  The app must degrade gracefully — losing Premium returns it to the free state,
  never to a broken one.
- **Complimentary access:** selected testers may be granted Premium by us. It is a
  server-side flag with an expiry, indistinguishable in the app from a paid
  subscription, and it never unlocks anything the paid flow cannot.
- **Offline behaviour:** the app must work offline for a reasonable grace period
  using a signed, time-bounded entitlement assertion cached on the device. A user on
  a plane is not a pirate. The assertion must expire and be revalidated, and expiry
  must not destroy user data.
- **Clock tampering:** grace periods use server time when available and must not be
  extendable indefinitely by changing the device clock.

### 4.4 Anti-abuse, proportionately

Account and device sharing is the realistic risk. The controls are: a device limit, a
subscription status page, an activation log visible to the account owner, and the
ability to revoke. Nothing here justifies device fingerprinting, background
phone-home, or hardware attestation in a first version.

---

## 5. Data model sketch

Not final; written to expose the shape and the invariants.

```
account      id, email (unique, lowercased), password_hash, created_at,
             status (active | suspended | deleted), deletion_requested_at
product      id, name, description, price_cents, currency, interval (month),
             active
order        id, account_id, product_id, provider, provider_order_id (unique),
             amount_cents, currency, status (pending | paid | refunded | failed),
             created_at
subscription id, account_id, product_id, provider_subscription_id (unique),
             status (active | past_due | cancelled | expired | revoked),
             current_period_start, current_period_end, cancel_at_period_end,
             comp (bool), comp_expires_at
entitlement  id, account_id, product_id, subscription_id, type (premium),
             status (active | grace | revoked), effective_from, effective_to,
             revoked_at, revoke_reason
device       id, account_id, device_public_id (unique per account),
             label, created_at, last_seen_at, revoked_at
release      id, platform, version_name, version_code, channel, artifact_url,
             sha256, min_supported_version, notes, published_at, status
event        id, kind, provider_event_id (unique), payload_hash, received_at
```

Invariants:

- No licence key exists. Entitlement is derived from `subscription` + `entitlement`,
  so there is nothing to share, leak or lose.
- `device` uniqueness is per account, so one account cannot farm activations.
- `product.price_cents` is the single source of the displayed price; the app hardcodes
  no amount.
- Comp access is `subscription.comp = true` with `comp_expires_at`; it expires on its
  own and never becomes a permanent grant by accident.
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

GET  /v1/entitlements                      # free | premium, period end, comp flag
POST /v1/device/activate                   # { devicePublicId, label } → token
POST /v1/device/deactivate                 # { deviceId }
GET  /v1/devices
POST /v1/billing/portal                    # server-mints a link to the provider portal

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
- Subscriptions: active / past_due / cancelled, period end, comp grants with expiry.
- Orders: paid / refunded / failed, with the provider's reference.
- Devices: per-account list with last-seen, revoke.
- Releases: upload artifact to R2, set version and minimum supported version, roll
  out to a channel, roll back.
- Operations: recent webhook failures, activation failures, error rates.

Access rules: at least two named admins, MFA mandatory, every mutating action
attributed and logged, no shared credentials. Revoking Premium must be possible in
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
  clipboard content, file names, or anything from HWB Link sessions.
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
- No payment provider selected, no checkout page, no live price. $4.99/month is a proposal, not a stored product.
- No account system, no login screen, no token storage.
- No admin dashboard.
- No release endpoint.
- No analytics SDK or endpoint.

The Android app in this repository remains fully local-first and functional with no
backend at all. That is the current shipped state and it is intentional.

---

## 12. Client capabilities already present

Audited so the backend phase does not add native dependencies it does not need.

| Capability | Available today | Consequence |
|---|---|---|
| HTTPS requests | `fetch` in JS, `INTERNET` permission | Every API call can be plain JS |
| Token storage | `expo-secure-store` (Keystore-backed) | Session and entitlement tokens can be stored without new native code |
| System UI | `expo-system-ui`, `expo-status-bar` | Account screens can be pure JS |
| Deep links | `expo-linking`, scheme `mobile` | Email magic-link landing works without native changes |
| App version info | `expo-constants` | The client can report its version to the API |

**Requirement: none.** No new native authentication dependency is needed for the
next phase. `fetch` plus `expo-secure-store` covers login, refresh and entitlement
checks. If a future requirement genuinely needs native code (device attestation,
Play Integrity, a VPN service), it must be presented as a separate decision with
its own APK release — never slipped into an OTA.

## 13. What the future UI can ship as OTA vs a new APK

The API is designed so the commercial layer can largely arrive over the air.

| Change | OTA | New APK |
|---|---|---|
| Login / account screens | Yes | |
| Subscription status, renewal date, cancellation UI | Yes | |
| Checkout hand-off (opens the website) | Yes | |
| Device management list and de-authorise | Yes | |
| Premium gating on existing features | Yes | |
| Analytics event additions (existing SDK) | Yes | |
| New native Auth/Firestore/VPN SDK | | Yes |
| `VPNService` for Virtual IP / relay | | Yes |
| New Android permission | | Yes |
| Play Integrity / device attestation | | Yes |
| App icon, splash, package id, signing key | | Yes |

Rule of thumb: if the change is a screen, a request, or a gate, it can be OTA. If
it needs a new permission, a new native module, or a background service, it is an
APK release.

## 14. Local sharing stays local

HWB Link pairing and file transfer run directly between the phone and the PC over
the LAN, TLS-pinned to the PC certificate. The backend has no role in that path:
no relay, no signal server, no session broker, no logging of transfers. A future
premium relay is a separate product surface and must never be inserted into the
local transfer path to justify a subscription.
