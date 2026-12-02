# Human Bridge — Android Phase 2 (Live Session: Text + File Transfer)

Phase 2 keeps the pinned TLS connection open after `SESSION_ESTABLISHED` and adds
bidirectional text messaging and bidirectional file transfer, matching the Windows
companion (Qoder, `HumanBridge.Core`) byte-for-byte.

## What changed

All native changes are confined to `modules/human-bridge-client`. No browser, tab,
history, download or WebView behaviour was touched.

### Native (Kotlin) — `modules/human-bridge-client/android/.../`

| File | Change |
|---|---|
| `protocol/Frames.kt` | Added FILE_* / CANCEL / EXTEND frame types, a `Limits` object (mirrors Windows `ProtocolLimits`), and `ProtocolException`. `MAX_BODY` stays `1 MiB + 4096`. |
| `protocol/Messages.kt` | **New.** Strict session/transfer frame builders + parsers (TEXT, FILE_OFFER/ACCEPT/REJECT/DATA/ACK/COMPLETE/RESULT, CANCEL, ERROR, BYE) and the `WireFrame` value type. UTF-8 is decoded with `REPORT` (malformed rejected, never replaced). Parsers reject trailing bytes. |
| `util/Utils.kt` | **New.** `FileNameSanitizer` (PC-mirroring path/control-char strip, 200-byte cap, reserved names) and `TextRateLimiter` (120 / 10 s). |
| `session/TransferManager.kt` | **New.** Bidirectional transfer engine: 512 KiB chunks, 8 MiB window, ACK every 4 MiB, SHA-256 verify, `.partial` → final atomic rename, cancellation, stall detection, 2 GiB cap. Plain threads (no coroutines). |
| `session/BridgeSession.kt` | **New.** Live session: single reader thread (partial-read frame loop), a single serialized writer (`sendLock`) so writes never interleave, idle / max-duration (240 min) / stall (45 s) timers, PING→PONG, ERROR/BYE teardown. |
| `pairing/PairingEngine.kt` | Added `keepAliveOnSuccess`. When true, the transport is **not** closed after `SESSION_ESTABLISHED`; it is returned for adoption as a session. PAIR_REQUEST now advertises `TEXT|FILES (0x03)`. Phase 1 behaviour preserved when `keepAliveOnSuccess=false`. |
| `HumanBridgeClientModule.kt` | Captures the live pinned `SSLSocket`, builds + starts a `BridgeSession`, and exposes `sendText`, `sendFile`, `acceptFile`, `rejectFile`, `cancelTransfer`, `isConnected`, `disconnect`. Emits `onConnection`, `onText`, `onFileOffer`, `onTransfer`, `onTransferComplete`, `onIdleWarning`. |

### JS/TS

| File | Change |
|---|---|
| `modules/human-bridge-client/index.ts` | Added session event + function types (`sendText`, `sendFile`, `acceptFile`, `rejectFile`, `cancelTransfer`, `isConnected`). |
| `components/human-bridge/HumanBridgeSession.tsx` | **New.** Live-session UI: message bubbles (Sent vs Delivered), file progress, incoming-offer Accept/Reject, composer + attach. |
| `app/human-bridge.tsx` | Added a `session` phase: on `onConnection connected`, transitions from pairing to the live-session screen; `endSession` disconnects. |

## Wire contract (must match Windows — verified against `Messages.cs`)

All big-endian. Envelope `[u32 body-length][u8 type][payload]`, `body = 1 + payload`,
`MAX_BODY = 1 MiB + 4096`.

- TEXT `0x10` — `{u32 id, str text}`
- FILE_OFFER `0x11` — `{u32 tid, str name(512), u64 size, bytes sha256(32)}`
- FILE_ACCEPT `0x12` — `{u32 tid}`
- FILE_REJECT `0x13` — `{u32 tid, u16 code}`
- FILE_DATA `0x14` — raw `{u32 tid, u32 idx, u32 len, raw[len]}`, `len == payload-12`
- FILE_ACK `0x15` — `{u32 tid, u64 received}`
- FILE_COMPLETE `0x16` — `{u32 tid}`
- FILE_RESULT `0x17` — `{u32 tid, u8 ok, u16 code, str msg(512)}`
- CANCEL `0x18` — `{u32 tid, str reason(256)}`
- ERROR `0x30` — `{u16 code, str msg(256)}`
- BYE `0x31` — `{str reason(256)}`

Transfer ids: Android allocates `< 0x80000000`; PC allocates `>= 0x80000000`. Android
rejects incoming offers outside the PC range. Max file 2 GiB.

## Delivered vs Sent

- **Text** is marked Delivered only once the frame is written to the socket (no optimistic
  ack — the protocol has no text ack).
- **File** completion is reported only after a `FILE_RESULT` with `Ok` (SHA-256 verified by
  the receiver).

## Security invariants (unchanged)

- TLS 1.2/1.3 only, cert pinned `SHA-256(DER)` to QR `tls`, constant-time compare, no CA.
- Keystore `HumanBridge-Device-Identity-v1`, P-256, IEEE P1363 signatures.
- QR `sid`/`cred` single-use, never persisted/logged. No cloud relay, no public listener.
- **No message contents, keys or credentials are logged.** Text is emitted to JS for display
  only, never logged natively.

## Verification status

| Layer | Status |
|---|---|
| TypeScript (`tsc --noEmit`) | **Pass** (exit 0) |
| JS engine/transfer tests | **Pass** — engine 27/27, transfer 11/11, probeEngine 11/11 (WebRTC path, unaffected) |
| Kotlin compilation | **On EAS** — no local JDK; verified via cloud `assembleRelease` |
| Kotlin unit tests | Not run locally (no JDK); existing 4 test files retained |
| Physical Android↔Windows text | **Not yet verified** — requires a real PC listener + phone |
| Physical Android↔Windows file | **Not yet verified** — requires a real PC listener + phone |

The session/transfer engine is a faithful port of the Windows C# `TransferManager`/
`BridgeSession` and the reference Kotlin app shipped in the companion ZIP, so the wire
behaviour matches by construction; on-device confirmation against the live Windows app is
still outstanding.
