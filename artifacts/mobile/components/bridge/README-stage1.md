# Human Bridge — Stage 1: text between PC and Android

Isolated feature. Nothing here is wired into public navigation. No existing
browser, privacy, AI, tab, download or settings file was modified.

Stage 0 (`README.md`, the Android WebView WebRTC gate) is untouched and still
passes its own drift guard.

## What this does

Text, both directions, between a PC browser tab and the Human Web Browser on
Android, over one encrypted WebRTC `RTCDataChannel`. Signalling is manual
copy/paste, so there is no server, no domain, no database and no cloud storage
anywhere in the path. No TURN server, so no relay ever carries a byte.

```
PC:      HumanBridge.html           (standalone file, double-click, no build step)
Android: /bridge-text route         (isolated screen, invisible WebView host)
both:    human-bridge-engine.js     (single source of protocol truth)
```

## Files

```
HumanBridge.html                                          the PC companion (generated; do not edit)
artifacts/mobile/app/bridge-text.tsx                      the Android screen (hand-written)
artifacts/mobile/components/bridge/human-bridge-engine.js the engine (source of truth)
artifacts/mobile/components/bridge/templates/desktop.html PC layout + UI wiring
artifacts/mobile/components/bridge/templates/host.html    Android WebView host + command bridge
artifacts/mobile/components/bridge/HostHtml.ts            generated embed of host.html (do not edit)
artifacts/mobile/components/bridge/__tests__/engine.test.mjs     26 engine tests
scripts/generate-human-bridge.js                          build + drift guard for both clients
scripts/bridge-stage1-desktop.js                          two-tab proof in real Chromium
artifacts/mobile/components/bridge/desktop-stage1-result.json     machine-readable desktop result
```

The engine is embedded in both clients by the same generator, so the signalling
format (`HB1.<O|A>.<D|S>.<payload>.<checksum>`) and the message frame are
byte-identical by construction rather than by convention.

## Protocol

### Signalling code

```
HB1.O.D.<base64url payload>.<10 hex of sha256(payload)>
 |  | |
 |  | +-- D = direct (iceServers: [])   S = STUN (one server)
 |  +---- O = offer                     A = answer
 +------- version
```

The payload is `{ v, id, l, sdp }`. The checksum covers the base64 payload, so a
truncated or edited code is rejected before it ever reaches
`setRemoteDescription`. Whitespace and newlines injected by a chat app or a
clipboard are stripped before parsing, so a mangled paste still works.

ICE gathering is awaited before export (`gatherTimeoutMs`, default 9 s), then
the code is exported anyway with a warning if gathering never completed. Without
that gate, the SDP would ship without candidates and the peer would never be
reachable.

### Message frame

```json
{ "t": "msg", "v": 1, "id": "m3", "ts": 1700000000000,
  "sha": "<sha256 of text>", "text": "..." }
```

Control frames: `hello` (peer label), `bye` (graceful close). Binary frames are
ignored with a warning — Stage 1 is text only.

The receiver recomputes SHA-256 and marks the bubble unverified if it does not
match. `integrity` is emitted as a separate event and logged as an error. The
payload is still displayed — hiding it would hide the tampering.

### Limits and guards

- One peer connection per engine instance. A second `startOffer` is refused
  without spawning another peer, so retry storms cannot create ghosts.
- Local pre-checks: empty text rejected, >32 KB UTF-8 rejected, send before
  `open` rejected with "Not connected yet".
- `connectionTimeout` (45 s) produces `FAILED`, one `failure` event, and a hard
  close. No automatic retry.
- `getStats` absence degrades to `null` fields instead of throwing.
- `factory(config)` is constructed as `new factory(config)` with a fallback to
  `factory(config)`, because headless Chromium rejects the bare call.

## Run the PC side

Open `HumanBridge.html` directly. It works from `file://` because that counts as
a secure context; no server is required.

```bash
node scripts/generate-human-bridge.js        # regenerate after editing the engine
```

## Run the Android side

```bash
cd artifacts/mobile
npx expo start --clear
```

Then open the route directly (it is deliberately absent from the UI):

```
exp://<your-lan-ip>:8081/--/bridge-text
```

or from the Expo Go dev menu: **Open a route** → `/bridge-text`.

`expo-clipboard` supplies Copy code / Paste to input, so no typing of a
900-character code on a phone keyboard is required.

## Manual two-device test (the only test that counts)

The desktop harness cannot prove Android. Run this on real hardware.

1. Put the phone and the PC on the **same Wi-Fi**. (`direct` mode has no STUN,
   so a shared network is required.)
2. PC: open `HumanBridge.html`. Set label `PC`, mode `Direct`, click
   **Create offer**. Wait for the status to read `OFFER READY`.
3. PC: click **Copy code**.
4. Phone: open `/bridge-text`. Set label `Android`, leave the STUN switch off.
5. Phone: click **Paste to input**, then **Accept offer**. Wait for
   `ANSWER READY`.
6. Phone: click **Copy code**.
7. PC: paste into "Code from the other device", click **Accept answer**.
8. Both should reach `CONNECTED`.

Then verify, in this order:

| # | Check | Expected |
|---|---|---|
| 1 | PC status | `CONNECTED` |
| 2 | Phone status | `CONNECTED` |
| 3 | Peer label on each side | shows the other device's label |
| 4 | PC → phone, ASCII | arrives identical, no `INTEGRITY FAILED` |
| 5 | PC → phone, `é 日本語 ✓` and a newline | arrives byte-identical |
| 6 | Phone → PC reply | arrives identical |
| 7 | Counters | sent/received agree on both sides |
| 8 | Local fingerprint A vs B | different values (each side has its own DTLS key) |
| 9 | Remote fingerprint A | equals local fingerprint B, and vice versa |
| 10 | DTLS state/cipher | `connected` / `TLS_AES_128_GCM_SHA256` (or `not reported`) |
| 11 | Activity log both sides | has `connected`, `text sent`, `text received`, `disconnected` |
| 12 | Activity log both sides | contains **no** message text |
| 13 | Phone taps **Close session** | PC shows `DISCONNECTED` |
| 14 | Reopen the PC file in a new tab | starts `IDLE`, no history, no peers |

Repeat with **Edge on the PC** for the second required pair (PC Edge ↔ Android
WebView). Then repeat once with the STUN switch **on**, both devices, to test the
Internet attempt; the disclosure box must be visible on the phone before that
run.

Copy **Copy diagnostics** from both sides if anything fails. Those reports
contain fingerprints, states, counters and the metadata log — never message
text.

### Expected failures

| Symptom | Meaning |
|---|---|
| `FAILED` after ~45 s, ICE `checking` | Devices are not on the same network, or the AP has client isolation on. Try STUN mode. |
| `FAILED` immediately, "We could not reach…" | The pasted code was truncated; copy it again from the sender. |
| `FAILED`, "That is an answer code, not an offer" | Offer and answer boxes were crossed. Start over. |
| Phone shows a blank screen | The WebView host failed; the error box on the screen carries the reason. |
| `WEBRTC MISSING` | This WebView build has no `RTCPeerConnection`; stop and report. |

## Offline checks

```bash
node scripts/generate-human-bridge.js --check                          # both clients in sync
node artifacts/mobile/components/bridge/__tests__/engine.test.mjs     # 26 engine tests
node scripts/bridge-stage1-desktop.js                                  # 26 real-Chromium steps
node scripts/bridge-stage1-desktop.js --browser=edge                   # same, on Edge
node scripts/bundle-check.js                                           # Metro bundle + route table
cd artifacts/mobile && ../../node_modules/.bin/tsc -p tsconfig.json --noEmit
node scripts/verify-ai-lock.js                                         # frozen AI region hash
node scripts/generate-bridge-probe-html.js --check                     # Stage 0 untouched
```

`bridge-stage1-desktop.js` drives the **shipped** UI — it clicks the real
buttons and reads the real textareas — so a PASS means the exact file a user
double-clicks works against itself. It adds no test hooks to the document.

## Editing

Change `human-bridge-engine.js`, `templates/desktop.html` or
`templates/host.html`, then:

```bash
node scripts/generate-human-bridge.js
```

Never edit `HumanBridge.html` or `HostHtml.ts` by hand: `--check` fails on drift,
so a shipped client can never carry a stale engine.

## Privacy properties

- Message text lives in memory for display only. It is never written to the
  activity log, never persisted, and disappears when the tab or screen closes.
- The activity log holds timestamp, direction, byte size, checksum, mode and
  connection events. Nothing else.
- No storage is enabled in the Android host WebView (`domStorageEnabled=false`),
  and file access is off.
- `direct` mode contacts no outside service at all.
- `stun` mode contacts exactly one configurable public STUN server, disclosed on
  screen before it is used, and it never sees message content.
- No TURN server exists in the code path; a relay candidate appearing in an SDP
  is logged as a warning, because it would mean the mode is not what it claims.

## Cleanup

Untracked work only.

```bash
git clean -fd HumanBridge.html artifacts/mobile/app/bridge-text.tsx artifacts/mobile/app/bridge-lab.tsx artifacts/mobile/components/bridge
rm scripts/generate-human-bridge.js scripts/bridge-stage1-desktop.js scripts/bridge-probe-desktop.js scripts/generate-bridge-probe-html.js scripts/bundle-check.js
```
