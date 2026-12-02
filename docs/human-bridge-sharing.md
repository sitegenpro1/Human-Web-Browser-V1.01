# Human Bridge — sharing (Phase 2)

Text and file sharing between the Human Web Browser on Android and the PC
companion, over the same encrypted channel that pairing already established.
No new transport, no new trust decision, no server.

## Why this rides the existing DataChannel

There were two candidate transports in the repo:

| Transport | Used by | Verdict |
|---|---|---|
| `human-bridge-engine.js` (WebRTC DataChannel) | `HumanBridge.html` on the PC, `/bridge-text` on Android | **Chosen.** Both sides run the same engine by construction, and the whole path is testable end to end on one machine. |
| Kotlin `human-bridge-client` (raw TLS, binary frames) | the separate Windows app | Left untouched. Its file-frame wire format is not in this repo, and inventing it would produce silent frame drops rather than errors. |

Sending a file over the DataChannel inherits everything pairing already
guarantees: DTLS encryption, and a fingerprint the user compares out loud. A
file is not a new kind of trust, only more frames.

## Wire format

Chunks are binary frames on the same channel. Control frames are JSON.

```
{u8 0x46}{u8 idLen}{id ascii}{u32 chunkIndex}{payload...}   binary, one chunk
{"t":"file-offer",  "id","name","size","mime","sha","chunks"}
{"t":"file-accept", "id"}
{"t":"file-reject", "id","reason"}
{"t":"file-done",   "id"}
{"t":"file-ack",    "id","sha","ok"}
{"t":"file-cancel", "id","reason"}
```

Design notes that are load-bearing:

- **The transfer id is inside every chunk.** Transfer ids are allocated per
  engine (`f1`, `f2`, …), so two peers both have an `f1`. Without the id in the
  chunk header, two concurrent transfers could interleave and a byte could land
  in the wrong file. There is a test that fails if this regresses.
- **No base64 on the wire.** Base64 would cost 33% more bandwidth and a full
  string copy per chunk. Base64 is used only at the JS↔WebView boundary, where
  JSON is the only safe channel.
- **Backpressure uses `bufferedAmount`.** The pump stops feeding when the
  DataChannel's send buffer exceeds a 16-chunk window and resumes when it
  drains, so a slow link throttles itself instead of growing an unbounded queue
  in memory.
- **Success is the receiver's call.** The sender goes to `verifying` after the
  last chunk and only reaches `done` on a `file-ack` with `ok: true`.

## Integrity

The sender hashes the whole file with SHA-256 before offering it. The receiver
reassembles the chunks, hashes the result, and compares. A mismatch means the
bytes are discarded, the sender is told, and the UI says the transfer failed.
Partial transfers are never written to disk.

## Failure handling

| Condition | Behaviour |
|---|---|
| Offer not accepted within 60 s | fails with "peer did not accept the file" |
| No progress for 45 s | fails with "transfer stalled" |
| Cancel from either side | stops the pump; a cancelled transfer can never later report success |
| Session closes mid-transfer | every in-flight row is failed with "session closed" rather than freezing at a percentage |
| Name contains a separator or `..` | rejected on both sides; the receiver never chooses a path from peer data |
| File under 1 byte or over 512 MB | rejected before any bytes move |

## Android UI

`app/bridge-text.tsx` gains a **Files** card; the PC companion gains a matching
section. Both show, per transfer: name, size, progress bar, bytes moved, live
speed, ETA, and exactly the buttons valid in that state.

Received files are written to the app's private document directory
(`HumanBridge/`), which needs no storage permission on any Android version.
A name that already exists gets a numeric suffix rather than overwriting.

State flow: engine events → `transferReducer` (merges by id, so a burst of chunk
updates re-renders one row instead of growing the list) → `TransferRow`.

## What is proven, and where

| Test | Scope | Result |
|---|---|---|
| `__tests__/transfer.test.mjs` | engine logic, two engines over a fake channel | 11/11 |
| `__tests__/engine.test.mjs` | pre-existing text/signalling behaviour | 27/27, no regression |
| `scripts/bridge-stage1-desktop.js` | text in real Chrome, real UI | 29/29 |
| `scripts/bridge-stage2-files.js` | **real files, real Chrome, both directions** | 19/19 |

Stage 2 moves a real UTF-8 file and a real 3 MiB random binary through the real
shipped UI and hashes the bytes the receiver actually ends up with:

```
saved text file is byte-identical (sha-256)   expected 1a5553df... got 1a5553df...
live progress with percent and speed          phone → · 256.0 KB / 3.0 MB · 8.3% · 41.7 MB/s · eta 0s
3 MB file is byte-identical (sha-256)         expected 3df70965... got 3df70965...
reverse direction (other peer -> PC) works
decline is reported to the sender
activity log never records file content
```

## Not proven

- **The Android WebView.** Stage 2 runs Chromium on the desktop. Passing there
  shows the protocol and the UI logic are correct; only a phone proves the
  WebView. This document does not claim otherwise.
- **A real phone↔PC transfer.** Requires the phone and PC on the same network
  plus a physical scan or code exchange.
- **The raw-TLS Windows app path.** Unchanged by this work; its "TLS handshake
  failed" is a separate, PC-side issue.

## Build artifact

`artifacts/mobile/hwb-universal.apk`, EAS build `4d1664cc-0415-4600-b649-4703e44fc4ae`.

| Check | Value |
|---|---|
| Size | 92,916,691 bytes (88.61 MB) |
| SHA-256 | `3E80B63A9D95A9CFE33F2F0BE8F7DA1A749FC53A906AEA7897741622E2D4101F` |
| Package | `com.humanwebbrowser.app` |
| minSdk / targetSdk | 24 (Android 7.0) / 36 (Android 16) |
| ABIs in `lib/` | `arm64-v8a`, `armeabi-v7a`, `x86_64` (84 native libs) |
| Permissions | `CAMERA` present, `RECORD_AUDIO` stripped |
| Native module | `HumanBridgeClient`, `getDeviceIdentity`, `startPairing`, `approvePairing`, `declinePairing`, `getTrustedDevices`, `removeTrustedDevice` in `classes.dex` |
| Sharing code | `offer-file`, `accept-file`, `reject-file`, `cancel-transfer`, `file-complete`, `pickFileForSending`, `saveReceivedFile`, `SharingPanel` in the embedded JS bundle |
| Signature | APK Signing Block present |

`TlsPinning` does not appear in the DEX by name because R8 obfuscates internal
Kotlin class names in a release build. The JS-facing module methods are present,
which is the reliable surface.

### Why gradle.properties is tracked

EAS uploads the existing `android/` directory and skips `expo prebuild`, so a
config plugin never touches `gradle.properties`. The ABI list therefore lives in
`artifacts/mobile/android/gradle.properties`, which is now committed with `-f`.
The first universal attempt shipped arm64-only at 42 MB because that line still
read `arm64-v8a`; the plugin edit was inert. This is caught by inspecting `lib/`
in the produced APK, not by trusting the file size.
