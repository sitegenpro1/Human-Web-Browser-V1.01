# Human Bridge — Stage 0: Android WebView WebRTC proof

Isolated feasibility gate. Nothing here is wired into public navigation, and no
existing browser, privacy, AI, tab, download or settings file was modified.

## What this proves

| # | Claim | Where it runs |
|---|---|---|
| 1 | `RTCPeerConnection` exists in the app's WebView | Android screen |
| 2 | A 2nd `RTCPeerConnection` can be constructed locally | Android screen |
| 3 | `RTCDataChannel` can be created | Android screen |
| 4 | Offer / answer / ICE candidates exchange locally | Android screen |
| 5 | The channel opens and carries `HUMAN_BRIDGE_TEST` | Android screen |
| 6 | The payload is received byte-identical | Android screen |
| 7 | The transport is DTLS (SDP fingerprints + cipher stats) | Android screen |

Two peers live **inside one WebView**. No network, no STUN, no TURN, no
signalling server, no camera, no QR, no native WebRTC module, no new
dependency.

## Files

```
artifacts/mobile/app/bridge-lab.tsx                    the isolated probe screen
artifacts/mobile/components/bridge/WebRtcProbe.html    probe document + probe engine (source of truth)
artifacts/mobile/components/bridge/WebRtcProbeHtml.ts  generated embed of the same bytes (do not edit)
artifacts/mobile/components/bridge/__tests__/probeEngine.test.mjs   engine unit tests
scripts/generate-bridge-probe-html.js                  html -> ts generator (use --check to detect drift)
scripts/bridge-probe-desktop.js                        desktop proof in real Chromium via CDP
scripts/bundle-check.js                                offline Metro bundle validity check
```

## Run on the phone (Expo Go)

```bash
cd artifacts/mobile
npx expo start --clear
```

Open the app on the Android device, then navigate to the route directly:

```
exp://<your-lan-ip>:8081/--/bridge-lab
```

or from the Expo Go dev menu: **Open a route** → `/bridge-lab`.

The screen runs the probe automatically on mount. It shows:

- an overall verdict (`PASS` / `FAIL` / gate closed)
- one row per step, each `PASS`, `FAIL`, or `INFO`
- SDP sizes, both DTLS fingerprints, DTLS state and cipher, candidate pair types
- a mirrored console of the probe document
- **Copy diagnostics**, which puts the full report on the clipboard as text

If `RTCPeerConnection` is missing, the screen shows the gate-closed message and
the verdict is `FAIL - WEBRTC UNAVAILABLE IN THIS WEBVIEW`. Per the agreed
gate, that stops the native-module route until you decide otherwise.

The WebView itself is rendered off-screen (1px, opacity 0). Nothing about it
touches the browser engine's WebView, cookies, storage or tabs.

## Run on the desktop (same engine, real WebRTC)

Open `WebRtcProbe.html` directly in Chrome, Edge or Firefox — no server needed.
It runs the identical probe engine and paints the same report in the page.

Or run it headless and record a machine-readable result:

```bash
node scripts/bridge-probe-desktop.js            # Chrome/Edge, headless
node scripts/bridge-probe-desktop.js --headed   # watch it happen
node scripts/bridge-probe-desktop.js --browser=edge
```

Writes `artifacts/mobile/components/bridge/desktop-probe-result.json`.

**Desktop PASS is not Android evidence.** The desktop run proves the probe
logic and the engine against a real WebRTC stack; only the phone can prove the
app's WebView.

## Offline checks

```bash
node scripts/generate-bridge-probe-html.js --check         # html/ts drift guard
node artifacts/mobile/components/bridge/__tests__/probeEngine.test.mjs   # 10 engine tests
node scripts/bundle-check.js                               # Metro bundle + route table
cd artifacts/mobile && ../../node_modules/.bin/tsc -p tsconfig.json --noEmit
node scripts/verify-ai-lock.js                             # frozen AI region hash
```

`bundle-check.js` builds the real `expo-router/entry` bundle for Android with
the project's own Metro config, then asserts the route table, the probe embed,
the WebView module and the protected browser/AI code are all present. Delete
`artifacts/mobile/.expo-bundle-check/` afterwards (it is scratch output, not
tracked).

## Editing the probe

`WebRtcProbe.html` is the only place to change the probe. Then regenerate:

```bash
node scripts/generate-bridge-probe-html.js
```

`WebRtcProbeHtml.ts` is generated and hash-stamped. `--check` fails on drift, so
the screen can never load a stale or hand-edited probe.

## Expected failure modes and what they mean

| Symptom | Meaning |
|---|---|
| `api-rtc` FAIL | WebView has no `RTCPeerConnection`. Gate closed. |
| `dc-create` FAIL | Constructor exists but DataChannel support is absent. Gate closed. |
| `ice-connect` FAIL, both `iceConnectionState=new` | Local ICE never completed — unusual for a loopback host pair. |
| `dc-open` FAIL with timeout | SCTP/DTLS never negotiated; usually a WebView build quirk. |
| `recv-text` FAIL with "payloads seen: []" | Channel opened but no frame arrived. |
| `recv-text` FAIL with a different string | Something rewrote the payload. |
| `dtls` INFO not PASS | The WebView does not report transport cipher stats. Not a failure — fingerprints are still displayed and compared. |

## Cleanup

Untracked work only. To discard the whole probe:

```bash
git clean -fd artifacts/mobile/app/bridge-lab.tsx artifacts/mobile/components/bridge
rm scripts/generate-bridge-probe-html.js scripts/bridge-probe-desktop.js scripts/bundle-check.js
```
