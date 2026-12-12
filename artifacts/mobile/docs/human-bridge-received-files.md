# Received files — public Downloads storage

Phase 2 originally wrote received files to app-private external storage:

```
/storage/emulated/0/Android/data/com.humanwebbrowser.app/files/HumanBridge/
```

That path is hidden from file managers and Gallery on Android 11+, is not indexed
by MediaStore, and is deleted when the app is uninstalled. Files were received
correctly but effectively unfindable.

## Destination

Every received file — documents, archives, images, video, audio — is saved to one
predictable public folder:

```
Downloads/HWB Link/
```

MediaStore `RELATIVE_PATH` is `Download/HWB Link/` (singular `Download`, with the
trailing slash MediaStore requires). The user-facing label is `Downloads/HWB Link`.

## Android 10+ (API 29+)

`MediaStoreStorage` (`storage/ReceivedFileStorage.kt`):

1. `resolver.insert()` a row into `MediaStore.Downloads.EXTERNAL_CONTENT_URI` with
   `DISPLAY_NAME`, `MIME_TYPE`, `RELATIVE_PATH` and `IS_PENDING = 1`.
2. Stream `FILE_DATA` chunks straight into that row. No temp file, so a 300 MB
   file is written once and never copied.
3. On `FILE_COMPLETE`, compare the incremented SHA-256 digest.
4. Only if it matches, set `IS_PENDING = 0` and write `SIZE`.

While pending, the row is invisible to every other app.

## Android 7–9 (API 24–28)

`LegacyStorage`:

1. `File.createTempFile("hwb-<uuid>-", ".part", Downloads/HWB Link/)` — atomically
   exclusive, so two concurrent transfers can never share a partial.
2. Stream into the `.part` file.
3. Verify SHA-256.
4. `renameTo()` the final de-duplicated name.
5. Register with `MediaScannerConnection` to obtain a `content://` URI.

A `file://` URI would throw `FileUriExposedException` when passed to another app on
API 24+, which would break Open and Share. The media scan is what makes them work.

`WRITE_EXTERNAL_STORAGE` is requested (never `MANAGE_EXTERNAL_STORAGE`) and only on
API ≤ 28. If it is denied, the app refuses the transfer and explains why rather than
silently saving somewhere else.

## Integrity fix: no shared partial

Previously `FileNameSanitizer.uniqueFile()` chose the destination at offer time and
the partial was `finalFile + ".partial"`. Two concurrent offers with the same
sanitized name could resolve to the same path, and `FileOutputStream` truncation
would let both transfers write into one file — a corrupt result that could still be
published.

Now:

- Each transfer owns a `ReceivedFileSink` created at offer time. No path is shared.
- Name allocation is serialized (`nameLock`) around allocate-and-insert, so two
  transfers of `report.pdf` become `report.pdf` and `report (1).pdf`.
- SHA-256 is accumulated while streaming rather than re-reading the file, so
  verification costs no extra I/O on a large transfer.
- Failed, rejected, cancelled and stalled transfers abort their sink, which deletes
  the partial file or the pending MediaStore row.
- `cleanupStale()` removes pending rows older than 24 hours (MediaStore) or `.part`
  files older than 24 hours (legacy). It never touches a completed file.

## Event contract

`onTransferComplete` now carries the public destination:

| Field | Meaning |
|---|---|
| `contentUri` | `content://` URI, valid for Open and Share |
| `displayName` | final de-duplicated name |
| `mimeType` | resolved from the extension |
| `size` | bytes written |
| `relativePath` | `Downloads/HWB Link` |
| `fullLocation` | `Downloads/HWB Link/report.pdf` |
| `finalPath` | now the same `content://` URI; never an app-private path |

`HumanBridgeSession.tsx` previously received `finalPath` and discarded it. It now
stores the full metadata on the transfer item and renders a completed-file card.

## Race conditions closed

Each of these was reachable in the first cut of this change:

1. **Cancel during publish.** `finish()` clears `IS_PENDING`, then the status
   update happened under the lock. A cancel landing in between found the
   transfer still `ACTIVE`, removed it, and called `abort()` — which deleted the
   row that had just been published. The transfer is now claimed out of
   `incoming` *before* `finish()`, and `abort()` is a no-op once published.
2. **Declined offer leaked a row.** The sink was created at offer time, so
   declining left a pending MediaStore row (or `.part` file) for the 24-hour
   sweep. `rejectIncoming` now aborts it immediately.
3. **Write failure killed the session.** An `IOException` from the sink (disk
   full, revoked volume) propagated out of `handleData` into the read loop,
   which reports "network connection lost" and tears the session down. It now
   fails only that transfer and reports `Couldn't save file`.
4. **Slow insert stalled the read loop.** `createSink` ran inside the transfer
   lock, so a slow MediaStore insert blocked ACKs for every other transfer. It
   now runs outside the lock, then re-checks the id and offer budget under it.

## UI

Completed card: icon by MIME type, filename, size, type label, verified location,
and three actions that actually work:

- **Open** — `ACTION_VIEW` with the file's MIME type and read grant.
- **Share** — `ACTION_SEND` with `EXTRA_STREAM` and read grant.
- **Copy location** — copies `Downloads/HWB Link/<filename>`.

No "Show in folder" button is present: a reliable folder intent does not exist
across the API range this app supports.

Intents are launched with `startActivity` and classified from
`ActivityNotFoundException`. `resolveActivity` is deliberately not used: on
Android 11+ it returns null unless the target is declared in `<queries>`, which
would report "no app" even when a handler exists. That would have broken Open and
Share for every file.

Failure modes handled: no app can open the type, URI revoked/deleted, file moved.

## Transfer feedback

- `Receiving file…` while bytes are arriving.
- `Verifying file integrity…` once all bytes are in and the digest is compared.
- `Saved to Downloads / HWB Link` only after publication succeeds.
- `Transfer cancelled` / `Declined` keep their own status rather than being
  reported as a save failure, and no failure alert is shown for them.

Live line shows received/total, percentage, throughput from smoothed samples,
and an ETA that stays hidden until more than 1 s of real data and 2% progress.

## Verification status

| Level | Result |
|---|---|
| TypeScript `tsc --noEmit` | pass |
| JS tests (engine 27, transfer 11, probeEngine 10) | pass |
| Kotlin unit tests added | `StorageTest.kt` — sanitizer, MIME mapping |
| Kotlin compilation | via EAS build |
| Real device PC→Android transfer | **not yet run** |

Android 10+ and legacy behaviour, concurrent transfers, and the 100 MB / 300 MB
cases require a physical device and are not verified by this change alone.

## Build pipeline note

`artifacts/mobile/.easignore` was never applied: EAS archives from the git root
in this monorepo. Every build uploaded 366 MB (node_modules and local APKs) and
took ~17 minutes. Rules now live in the git-root `.easignore`, so the archive is
4.6 MB and uploads in about 15 seconds.

