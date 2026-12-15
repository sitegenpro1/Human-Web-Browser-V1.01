# IP Protection UI — Design Reference

**Status:** archived reference. Removed from the release. Not an active route or control.
**Archived on:** 2026-12-14, from `artifacts/mobile/app/settings.tsx` at commit `83cd503`.
**Why archived:** the control advertised a "private relay server" that does not exist,
behind a "PREMIUM FEATURE" badge and a promise that "early access members get it free
for life". Both claims were false. The **modal and row design** were kept because a
future IP-privacy / relay capability is documented as planned research, and this is
the visual language it would arrive in.

---

## 1. Where things live

| Asset | Path |
|---|---|
| Original settings source (verbatim, includes the modal) | `docs/design-reference/source/settings.tsx.original` |
| Modal screenshot | `docs/design-reference/screenshots/ip-protection-modal-412.png` |
| Row + surrounding Settings section | `docs/design-reference/screenshots/settings-privacy-and-demo-data-393.png` |
| Active UI | **removed** from `app/settings.tsx` in this cleanup |
| Bundled in APK | **no** — the JSX and styles were deleted from the shipped screen |

The screenshot shows the real modal over the real Settings screen. The device's
public IP that appeared in the background row was redacted before archiving.

---

## 2. The row (inside Settings → Privacy)

A list row in the same group as "Your IP Address".

```
flexDirection row, alignItems center
paddingHorizontal 14, paddingVertical 13, gap 10
│
├── left column: flex 1, gap 3
│     ├── label row: flexDirection row, gap 8
│     │     ├── "IP Protection"   15/400/foreground
│     │     └── PREMIUM badge     bg #FFB020 @ 9%, radius 6,
│     │                           paddingH 6, paddingV 2, row gap 3,
│     │                           star icon 9px #FFB020,
│     │                           text 9/700/#FFB020, letterSpacing default
│     └── description  "Route traffic through a private relay"
│                      12/400/mutedForeground, gap 3 from the label row
└── trailing lock icon, Feather "lock", 16px, mutedForeground
```

Separators between rows are 1 px `border`, inset 0 in this group.

The row is a `Pressable` that opened a modal — it did **not** navigate, and it had no
disabled state. For a real feature, prefer making the whole row navigate to a real
sub-screen; the modal is the weaker pattern here.

---

## 3. The modal

```
overlay:  flex 1, rgba(0,0,0,0.72), centre both axes, padding 28
panel:    width 100%, maxWidth 360, borderRadius 20, borderWidth 1,
          padding 24, alignItems centre, gap 12,
          bg colors.toolbar, border colors.border
```

Contents, top to bottom:

1. **Icon well** — 60 × 60, `borderRadius 30`, bg `#FFB020` @ 9 %, `marginBottom 4`,
   Feather `shield` at 28 px in `#FFB020`.
2. **Title** — `"IP Protection"`, 18/700/`foreground`, centred.
3. **Badge** — row; container `paddingH 10, paddingV 4, borderRadius 10,
   borderWidth 1`, bg `#FFB020` @ 9 %, border `#FFB020` @ 25 %; star icon 10 px
   `#FFB020` + label 11/700/`#FFB020`. Label was `"PREMIUM FEATURE"`.
4. **Body** — 13/400/`mutedForeground`, centred, lineHeight 20. Two paragraphs
   separated by a blank line.
5. **Button** — `borderRadius 12, paddingVertical 13, paddingHorizontal 40,
   marginTop 4`, bg `#FFB020`, label 14/700/`#000`. Label `"Got it"`.

The amber `#FFB020` family is the app's `warn` token. That is why the modal reads as
a caution/upgrade surface rather than a neutral one — the accent is doing real work
and should be kept for any future paid capability.

---

## 4. Copy that must not return

| Removed string | Why |
|---|---|
| `"Route traffic through a private relay"` | No relay exists |
| `"When activated, all your browsing traffic is routed through a private relay server — websites will see the relay's IP instead of yours."` | Describes an unimplemented capability as if it were one tap away |
| `"This feature is available on the premium plan. Early access members get it free for life."` | No premium plan, no early access programme |
| `"PREMIUM FEATURE"` badge | Implies a purchasable tier |

If a relay or virtual-IP capability is built later, the copy must state the actual
guarantee (what the server sees, what it logs, what it does not protect) and the UI
must be disabled with an honest "Not available yet" state until it works end to end.

---

## 5. Reuse notes

- The **row** is a good fit for a future "Network privacy" setting group: label,
  short description, amber premium badge, trailing state icon.
- The **modal** is a good fit for any one-time explanation of a paid capability:
  icon well → title → status badge → two short paragraphs → single dismiss button.
- Both are independent of the fake feature: rename, keep the geometry, replace the
  text.
- Do not reuse the modal to *sell*. The archived monetization design
  (`MONETIZATION_UI_REFERENCE.md`) owns pricing presentation; this owns the
  explainer.

See `docs/FUTURE_BACKEND_ARCHITECTURE.md` for the status of the relay itself: planned
research, not an existing feature, and not assumed to be a Cloudflare Workers
capability.
