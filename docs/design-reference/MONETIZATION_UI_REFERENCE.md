# Monetization UI — Design Reference

**Status:** archived reference. Not a live screen. Not bundled into the APK.
**Archived on:** 2026-12-14, from `artifacts/mobile/app/waitlist.tsx` at commit `83cd503`.
**Why archived:** the screen shipped fabricated pricing ($4/mo, $8/mo) for plans that
could not be purchased, plus a locally-stored waitlist presented as a real signup.
Those claims were removed from the release. The **visual design** was kept because it
is the intended basis for the real monthly **HWB Premium** subscription UI.

---

## 1. Where things live

| Asset | Path |
|---|---|
| Original screen source (verbatim) | `docs/design-reference/source/waitlist.tsx.original` |
| Screenshots | `docs/design-reference/screenshots/waitlist-*.png` |
| Active route | **none** — `app/waitlist.tsx` was deleted |
| Bundled in APK | **no** — the file is outside the Expo Router `app/` directory and is imported by nothing |

The archived source is a verbatim copy. It imports `@/context/AppContext` and
`@/hooks/useColors`, which do not resolve from `docs/`. It is documentation, not a
compilable module. To revive it, copy it back into `artifacts/mobile/app/` and restore
the imports.

---

## 2. Screenshots

Captured from the live screen through the Expo web renderer at four Android phone
widths, plus the two interaction states.

| File | Viewport | Size (px) | Shows |
|---|---|---|---|
| `waitlist-320x640.png` | 320 × 640 | 320 × 1114 | Small legacy phone. Note the footnote wraps to 2 lines and the hero subtitle to 4. |
| `waitlist-360x800.png` | 360 × 800 | 360 × 1100 | Baseline Android width |
| `waitlist-393x852.png` | 393 × 852 | 393 × 1100 | Pixel-class width, default state |
| `waitlist-412x915.png` | 412 × 915 | 412 × 1100 | Large Android width |
| `waitlist-393x852-error.png` | 393 × 852 | 393 × 1122 | Invalid-email state: red 1.5 px border, inline error, banner absent |
| `waitlist-393x852-success.png` | 393 × 852 | 393 × 1174 | Success state: green banner + updated count line |

Styling colour values in the screenshots are the **dark** palette, which is the app
default (`useColors` falls back to `dark`). The screen is fully themed and also has a
light variant — see §4.

> The navigation header in the screenshots is rendered by react-navigation's web
> fallback and appears light. On Android it uses the app's `toolbar` colour. The body
> content below the header is identical to the native rendering.

---

## 3. Layout

Vertical stack inside a `ScrollView`.

```
ScrollView
  contentContainerStyle: paddingHorizontal 20, paddingTop 16, gap 16,
                         paddingBottom insets.bottom + 40
│
├── 1. Hero card            (always)
├── 2. Success banner       (conditional)
├── 3. Email section        (always)
│     ├── input wrapper
│     ├── inline error      (conditional)
│     ├── primary button
│     └── footnote
├── 4. "Plans" heading
└── 5. Plan cards           (vertical stack, gap 12)
```

Measured at 393 px wide, default state, total content height **≈ 1 100 px**.

Order is fixed. The success banner sits between the hero card and the email
section, so its appearance pushes everything below it down by ~46 px — it does not
overlay.

---

## 4. Design tokens

Colours come from `artifacts/mobile/constants/colors.ts` through `useColors()`.
Never hardcode a hex value in a revived screen; use the token.

| Token | Dark (default) | Light |
|---|---|---|
| `background` | `#080810` | `#F2F2FA` |
| `foreground` | `#EEEEFF` | `#0D0D1A` |
| `card` | `#10101E` | `#FFFFFF` |
| `border` | `#1C1C30` | `#E0E0EE` |
| `primary` | `#7B5CFF` | `#5B3FE8` |
| `primaryForeground` | `#FFFFFF` | `#FFFFFF` |
| `mutedForeground` | `#5A5A78` | `#7878A0` |
| `clean` | `#00D4A0` | `#00C896` |
| `blockStrict` | `#FF4545` | `#FF3B30` |

Type scale — Inter, loaded globally by `app/_layout.tsx`:

| Use | Font | Size | Line height |
|---|---|---|---|
| Hero title | `Inter_700Bold` | 22 | default |
| Hero subtitle | `Inter_400Regular` | 14 | 20 |
| Count line | `Inter_500Medium` | 12 | default |
| Success text | `Inter_500Medium` | 13 | default |
| Input text | `Inter_400Regular` | 15 | height 50 |
| Error text | `Inter_400Regular` | 13 | default, marginTop −4 |
| Button label | `Inter_600SemiBold` | 15 | default |
| Footnote | `Inter_400Regular` | 11 | default, centred |
| Section heading | `Inter_700Bold` | 18 | default, marginTop 8 |
| Plan name | `Inter_700Bold` | 16 | default |
| Plan price | `Inter_700Bold` | 22 | default |
| Badge text | `Inter_600SemiBold` | 11 | default |
| Feature text | `Inter_400Regular` | 13 | default |

---

## 5. Component specification

### 5.1 Hero card

```
borderRadius 16, borderWidth 1, padding 20, gap 8
bg  primary @ 9%   (colors.primary + "18")
bdr primary @ 27%  (colors.primary + "44")
```

Contents, in order:
1. `"Join the Human Web"` — 22/700/`foreground`
2. Subtitle — 14/400/20/`mutedForeground`
3. Count line — 12/500/`primary`, `marginTop` from the 8 px gap

The count line is a single string, one of:
- `"No sign-ups yet"` (0 stored)
- `"1 local sign-up stored"` (singular)
- `"N local sign-ups stored"` (plural)

It is 100 % local device state. It never came from a server and the string
`"stored"` was the only honest part of it.

### 5.2 Success banner (conditional)

```
borderRadius 12, borderWidth 1, padding 12
bg  clean @ 13%   (colors.clean + "22")
bdr clean @ 27%   (colors.clean + "44")
text 13/500/clean, single line
```

Copy: `"You're on the list. We'll be in touch when features launch."`
Cleared on any keystroke in the input.

### 5.3 Email section

```
gap 10 between input wrapper → error → button → footnote
```

**Input wrapper** — `borderRadius 12, borderWidth 1.5, paddingHorizontal 14,
paddingVertical 2`, bg `card`; border `border` normally, `blockStrict` while an
error is showing.

**Input** — height 50, 15/400/`foreground`, placeholder `"your@email.com"` in
`mutedForeground`, `keyboardType="email-address"`, `autoCapitalize="none"`,
`autoCorrect={false}`, `maxLength={200}`.

**Error line** — 13/400/`blockStrict`, `marginTop −4` so it tucks under the input.
Strings used: `"Please enter your email."`, `"Please enter a valid email."`,
`"Already on the waitlist."`

**Primary button** — `borderRadius 12, paddingVertical 15, alignItems center`,
bg `primary`; pressed → `opacity 0.85`. Label 15/600/`primaryForeground`.

**Footnote** — 11/400/`mutedForeground`, centred. One of the strings that had to
go: `"Emails stored locally for MVP demo. No server, no spam."`

### 5.4 Plans block

```
heading: 18/700/foreground, marginTop 8
cards:   gap 12, vertical stack
```

**Plan card** — `borderRadius 16, padding 16, gap 8`.
- normal: `borderWidth 1`, bg `card`, border `border`
- accented ("Popular"): `borderWidth 1.5`, border `primary`

**Popular badge** — `alignSelf flex-start`, `paddingHorizontal 10`,
`paddingVertical 3`, `borderRadius 10`, `marginBottom 4`, bg `primary`,
label 11/600/`primaryForeground`.

**Plan name** — 16/700; `primary` when accented, else `foreground`.
**Price** — 22/700/`foreground`.
**Feature row** — `flexDirection row, gap 8, alignItems center`;
dot 5 × 5, `borderRadius 3`, `primary` when accented else `clean`;
label 13/400/`mutedForeground`, `flex 1`.

Card heights differ with feature count (3 vs 4 vs 5 features) — they are **not**
equalised. That is deliberate and reads as a vertical list, not a grid.

---

## 6. Interaction states

| State | Trigger | Visual result |
|---|---|---|
| Idle | — | Neutral border, no banner, count line reflects local storage |
| Focused | Tap input | Native keyboard, no border change (RN default) |
| Error | Submit empty / malformed / duplicate | `blockStrict` border, inline red line, banner hidden |
| Success | Accepted address | Banner appears, count line increments, input clears, keyboard stays |
| Pressed | Touch down on button | `opacity 0.85` |
| Reset | Any keystroke | Error and banner both clear |

Validation is deliberately loose: non-empty, contains `@`, contains `.`. Lowercased
and trimmed before storage. Haptics: `Haptics.notificationAsync(Success)` on accept,
`Haptics.selectionAsync()` elsewhere in the screen family.

---

## 7. What must NOT be carried forward

These were the reason the screen was pulled:

- `$4/mo` and `$8/mo` — prices for plans with no purchase path. The approved proposal
  is a single **$4.99/month** Premium tier, server-driven, not a hardcoded string.
- The Free / Pro / Family three-tier model itself, if it does not exist. The real
  catalogue is Free + Premium.
- `"Popular"` on a tier nobody can buy.
- `"Emails stored locally for MVP demo. No server, no spam."`
- `"You're on the list. We'll be in touch when features launch."` — no list exists.
- The local-storage count presented as a waitlist total.
- Feature claims for unbuilt features ("Synced blocklists", "Elder Safety Mode",
  "Advanced filters", "Export history"). Research Mode and Family profiles already
  exist under different names; do not advertise them twice. The same rule applies to
  Virtual IP and unlimited file sharing: list them only once the service exists.

Keep the **form and finish**, drop the **offer**.

---

## 8. Reuse for the monthly Premium subscription

The commercial model is a **free browser with a monthly Premium subscription**. Core
browsing and the existing free AI/browsing features stay free and need no account.
Premium is proposed at **$4.99 USD per month**, sold through our own website, with
account login, server-verified payment, subscription status and device management.

The archived design adapts to that with these substitutions — no redesign of the
visual language:

| Archived element | Reuse as |
|---|---|
| Hero card | Premium header: product name, one-line promise, current subscription status |
| Count line | Subscription state: "Free plan" / "Premium · renews 14 Mar" (from the server, not local storage) |
| Email input | Account sign-in: email + password, or email → magic link |
| Primary button | `"Continue to secure checkout"` — opens the website; never collects card data in the app |
| Error line | Same slot: validation, "already subscribed", "payment failed" |
| Success banner | Same slot, green: `"Premium active on this account"` |
| Plan cards | **Two** cards: Free (what stays free) and Premium at `$4.99/mo` |
| "Popular" badge | `"Premium"` badge, same geometry, same accent treatment |
| Feature list with dots | Identical, listing only shipped features |
| Footnote | Honest one-liner: billing happens on our website; no card data touches the app |

Premium benefits are **future** and must not be advertised as available until each one
ships. The intended set:

- Virtual IP / privacy relay (planned research; see
  `docs/FUTURE_BACKEND_ARCHITECTURE.md` §10).
- Unlimited monthly file sharing through HWB Link. The current **2 GiB per-file**
  protocol limit is unchanged and is a technical cap, not a quota — it stays until
  separately reviewed.
- Other approved premium features as they are built.

Selected testers may receive complimentary Premium access. That is an account-side
flag set by us, never something the app grants itself.

Layout constraints that still apply: 20 px horizontal padding, 16 px section gap,
16 px card radius, 12 px control radius, the 22/700 price treatment, and the 5 px
feature dot.

**Do not implement checkout, accounts or subscription screens now.** When it is built,
the price still renders only from server-provided product metadata, and the button
stays disabled until that metadata loads. `$4.99/month` is the approved proposal, not
a hardcoded string in the app.

---

## 9. Reproducing the screenshots

The screen was rendered from the Expo web build:

```powershell
cd artifacts/mobile
npx expo start --web --port 8081
# open http://localhost:8081/waitlist
```

Widths were forced by setting `document.documentElement` and `body` width, then
capturing the full page. The success state requires submitting the form; the error
state requires an address without `@` or `.`. Local storage was cleared between runs.
