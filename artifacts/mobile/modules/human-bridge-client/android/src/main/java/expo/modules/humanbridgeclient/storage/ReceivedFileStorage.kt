package expo.modules.humanbridgeclient.storage

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import androidx.annotation.RequiresApi
import expo.modules.humanbridgeclient.util.FileNameSanitizer
import expo.modules.humanbridgeclient.util.MimeTypes
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Public folder every received file lands in, relative to the shared Downloads collection. */
const val HWB_SUBFOLDER: String = "HWB Link"

/** MediaStore RELATIVE_PATH form — note the trailing slash that MediaStore requires. */
const val HWB_RELATIVE_PATH: String = "Download/$HWB_SUBFOLDER/"

/** User-facing folder label, e.g. `Downloads/HWB Link`. */
const val HWB_LOCATION: String = "Downloads/$HWB_SUBFOLDER"

/** Metadata for a file that has been fully written, verified and published. */
data class SavedFile(
  /** `content://` URI for MediaStore/legacy-scanned files. Always shareable via intents. */
  val contentUri: String,
  /** Final display name, already de-duplicated against existing files. */
  val displayName: String,
  val mimeType: String,
  val size: Long,
  /** e.g. `Downloads/HWB Link` — the folder, not the full path. */
  val relativePath: String,
) {
  /** Full location shown by "Copy location", e.g. `Downloads/HWB Link/report.pdf`. */
  val fullLocation: String get() = "$relativePath/$displayName"
}

/**
 * A single in-flight destination for one incoming transfer.
 *
 * One sink per transfer id: two concurrent transfers of the same filename must never
 * share a destination, and an incomplete file must never be visible to other apps.
 */
interface ReceivedFileSink {
  val displayName: String
  val mimeType: String

  fun write(buffer: ByteArray, offset: Int, length: Int)

  /** Closes the stream and publishes the file. Only call after integrity verification. */
  fun finish(): SavedFile

  /** Closes and discards whatever was written. Safe to call twice. */
  fun abort()
}

/** Storage backend for received files. */
interface ReceivedFileStorage {
  /** False on legacy Android without WRITE_EXTERNAL_STORAGE. Always true on API 29+. */
  fun isReady(): Boolean

  /** Creates an isolated destination for one transfer. */
  fun createSink(suggestedName: String): ReceivedFileSink

  /** Removes partial records left behind by a crash. Never touches completed files. */
  fun cleanupStale()
}

object ReceivedFileStorageFactory {
  fun create(context: Context): ReceivedFileStorage =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      MediaStoreStorage(context.applicationContext)
    } else {
      LegacyStorage(context.applicationContext)
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Android 10+ — MediaStore Downloads, IS_PENDING while receiving.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Writes straight into a MediaStore pending record, so a 300 MB file is never copied
 * twice. `IS_PENDING = 1` keeps the entry invisible to other apps until the caller has
 * verified the SHA-256 and calls [finish]. A crash leaves a pending record, which
 * [cleanupStale] removes after 24 hours.
 */
@RequiresApi(Build.VERSION_CODES.Q)
class MediaStoreStorage(private val context: Context) : ReceivedFileStorage {
  private val resolver: ContentResolver get() = context.contentResolver

  private val collection: Uri
    get() = android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI

  override fun isReady(): Boolean = true

  /** Serializes name allocation + row insert so two concurrent offers cannot pick one name. */
  private val nameLock = Any()

  override fun createSink(suggestedName: String): ReceivedFileSink = synchronized(nameLock) {
    val sanitized = FileNameSanitizer.sanitize(suggestedName)
    val mime = MimeTypes.forName(sanitized)
    val name = allocateName(sanitized)

    val values = ContentValues().apply {
      put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name)
      put(android.provider.MediaStore.Downloads.MIME_TYPE, mime)
      put(android.provider.MediaStore.Downloads.RELATIVE_PATH, HWB_RELATIVE_PATH)
      put(android.provider.MediaStore.Downloads.IS_PENDING, 1)
    }

    val uri = resolver.insert(collection, values)
      ?: throw IOException("Could not create a Downloads entry.")
    return try {
      MediaStoreSink(resolver, uri, name, mime)
    } catch (e: Exception) {
      // Never leave a half-created pending record behind.
      runCatching { resolver.delete(uri, null, null) }
      throw IOException("Could not open the Downloads entry for writing.", e)
    }
  }

  override fun cleanupStale() {
    val cutoff = (System.currentTimeMillis() / 1000L) - STALE_SECONDS
    val selection = "${android.provider.MediaStore.Downloads.RELATIVE_PATH}=? AND " +
      "${android.provider.MediaStore.Downloads.IS_PENDING}=1 AND " +
      "${android.provider.MediaStore.Downloads.DATE_ADDED} < ?"
    runCatching {
      resolver.delete(collection, selection, arrayOf(HWB_RELATIVE_PATH, cutoff.toString()))
    }
  }

  /** De-duplicates against every file already visible in `Download/HWB Link/`. */
  private fun allocateName(rawName: String): String {
    if (!existsNamed(rawName)) return rawName
    val stem = rawName.substringBeforeLast('.', rawName)
    val ext = if (rawName.contains('.')) "." + rawName.substringAfterLast('.') else ""
    for (i in 1 until 10_000) {
      val candidate = "$stem ($i)$ext"
      if (!existsNamed(candidate)) return candidate
    }
    throw IOException("Could not allocate a unique file name.")
  }

  private fun existsNamed(name: String): Boolean {
    val projection = arrayOf(android.provider.MediaStore.Downloads._ID)
    val selection = "${android.provider.MediaStore.Downloads.RELATIVE_PATH}=? AND " +
      "${android.provider.MediaStore.Downloads.DISPLAY_NAME}=?"
    runCatching {
      resolver.query(collection, projection, selection, arrayOf(HWB_RELATIVE_PATH, name), null)
        ?.use { cursor -> return cursor.count > 0 }
    }
    return false
  }

  private class MediaStoreSink(
    private val resolver: ContentResolver,
    private val uri: Uri,
    override val displayName: String,
    override val mimeType: String,
  ) : ReceivedFileSink {
    private val out: OutputStream = resolver.openOutputStream(uri, "w")
      ?: throw IOException("Could not open the Downloads entry for writing.")

    private var written = 0L
    private var closed = false

    /** True once [finish] published the row. [abort] must never delete it after that. */
    private var finished = false

    override fun write(buffer: ByteArray, offset: Int, length: Int) {
      out.write(buffer, offset, length)
      written += length
    }

    override fun finish(): SavedFile {
      if (!closed) {
        out.flush()
        out.close()
        closed = true
      }
      val values = ContentValues().apply {
        put(android.provider.MediaStore.Downloads.IS_PENDING, 0)
        put(android.provider.MediaStore.Downloads.SIZE, written)
      }
      val updated = resolver.update(uri, values, null, null)
      if (updated <= 0) {
        // The row vanished or was refused: never report a file that isn't published.
        runCatching { resolver.delete(uri, null, null) }
        throw IOException("Could not publish the received file.")
      }
      finished = true
      return SavedFile(uri.toString(), displayName, mimeType, written, HWB_LOCATION)
    }

    override fun abort() {
      // A cancel that lands between finish() and the caller marking the transfer complete
      // must not delete a file the user just received.
      if (finished) return
      runCatching { if (!closed) out.close() }
      closed = true
      runCatching { resolver.delete(uri, null, null) }
    }
  }

  private companion object {
    /** 24 hours — long enough to outlive a crash, short enough not to leak space. */
    const val STALE_SECONDS = 24L * 60L * 60L
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Android 7–9 — public Downloads directory + media scan for a content:// URI.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Legacy path for API 24–28: writes a uniquely-named `.part` file inside
 * `Downloads/HWB Link/`, then renames it to the final name once verified.
 *
 * The finished file is handed to [MediaScannerConnection] so we get a `content://` URI
 * back — a `file://` URI cannot be passed to another app on API 24+, which would make
 * Open and Share fail with FileUriExposedException.
 */
class LegacyStorage(private val context: Context) : ReceivedFileStorage {

  internal fun appContext(): Context = context

  private val directory: File
    get() = File(
      Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
      HWB_SUBFOLDER,
    )

  /** Serializes final-name allocation so two concurrent finishes cannot pick one name. */
  private val nameLock = Any()

  override fun isReady(): Boolean =
    context.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
      android.content.pm.PackageManager.PERMISSION_GRANTED

  override fun createSink(suggestedName: String): ReceivedFileSink {
    val dir = directory
    if (!dir.exists() && !dir.mkdirs()) {
      throw IOException("Could not create the Downloads folder.")
    }
    val name = FileNameSanitizer.sanitize(suggestedName)
    val mime = MimeTypes.forName(name)
    // createTempFile is atomically exclusive: two concurrent transfers can never collide,
    // even for identical filenames. The transfer id is part of the prefix for forensics.
    val temp = File.createTempFile("hwb-${UUID.randomUUID()}-", ".part", dir)
    val stream = FileOutputStream(temp)
    return LegacySink(this, dir, temp, stream, name, mime)
  }

  /** Allocates the final name under the shared lock. Used by every sink at finish time. */
  internal fun allocateFinal(directory: File, displayName: String): File =
    synchronized(nameLock) { FileNameSanitizer.uniqueFile(directory, displayName) }

  override fun cleanupStale() {
    val dir = directory
    if (!dir.isDirectory) return
    val cutoff = System.currentTimeMillis() - STALE_MILLIS
    dir.listFiles()?.forEach { file ->
      if (file.isFile && file.name.endsWith(".part") && file.lastModified() < cutoff) {
        runCatching { file.delete() }
      }
    }
  }

  private class LegacySink(
    private val owner: LegacyStorage,
    private val directory: File,
    private val temp: File,
    private val out: OutputStream,
    override val displayName: String,
    override val mimeType: String,
  ) : ReceivedFileSink {
    private var written = 0L
    private var closed = false

    override fun write(buffer: ByteArray, offset: Int, length: Int) {
      out.write(buffer, offset, length)
      written += length
    }

    override fun finish(): SavedFile {
      if (!closed) {
        out.flush()
        out.close()
        closed = true
      }
      val target = owner.allocateFinal(directory, displayName)
      if (!temp.renameTo(target)) {
        try {
          temp.copyTo(target, overwrite = false)
          temp.delete()
        } catch (e: Exception) {
          runCatching { temp.delete() }
          throw IOException("Could not save the received file.", e)
        }
      }
      val uri = scan(target, mimeType) ?: Uri.fromFile(target).toString()
      return SavedFile(uri, target.name, mimeType, target.length(), HWB_LOCATION)
    }

    override fun abort() {
      runCatching { if (!closed) out.close() }
      closed = true
      runCatching { temp.delete() }
    }

    /** Registers the file with MediaStore; bounded wait so a slow scanner can't hang us. */
    private fun scan(file: File, mime: String): String? {
      val latch = CountDownLatch(1)
      var result: String? = null
      runCatching {
        MediaScannerConnection.scanFile(owner.appContext(), arrayOf(file.absolutePath), arrayOf(mime)) { _, uri ->
          if (uri != null) result = uri.toString()
          latch.countDown()
        }
        latch.await(5, TimeUnit.SECONDS)
      }
      return result
    }
  }

  private companion object {
    const val STALE_MILLIS = 24L * 60L * 60L * 1000L
  }
}

/**
 * Opens a received file with the system's default handler.
 * Returns `ok`, `no_app`, or `invalid`.
 */
fun openReceivedFile(context: Context, uri: String, mimeType: String): String {
  val parsed = runCatching { Uri.parse(uri) }.getOrNull() ?: return "invalid"
  val intent = Intent(Intent.ACTION_VIEW).apply {
    setDataAndType(parsed, mimeType)
    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  }
  return launch(context, intent)
}

/** Shares a received file through the system share sheet. */
fun shareReceivedFile(context: Context, uri: String, mimeType: String): String {
  val parsed = runCatching { Uri.parse(uri) }.getOrNull() ?: return "invalid"
  val intent = Intent(Intent.ACTION_SEND).apply {
    type = mimeType
    putExtra(Intent.EXTRA_STREAM, parsed)
    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  }
  return launch(context, intent)
}

/**
 * Launches an intent and classifies the outcome.
 *
 * Deliberately does not call `resolveActivity`: on Android 11+ that returns null unless
 * the target is declared in `<queries>`, which would report "no app" even when one exists.
 * `startActivity` itself is unaffected by package visibility, and throws
 * [android.content.ActivityNotFoundException] when nothing can handle the intent.
 */
private fun launch(context: Context, intent: Intent): String {
  return try {
    context.startActivity(intent)
    "ok"
  } catch (e: android.content.ActivityNotFoundException) {
    "no_app"
  } catch (e: SecurityException) {
    // URI grant refused, or a handler rejected the read permission.
    "no_app"
  } catch (e: Exception) {
    "invalid"
  }
}
