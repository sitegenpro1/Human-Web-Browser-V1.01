package expo.modules.humanbridgeclient.util

import android.webkit.MimeTypeMap

/**
 * Resolves a MIME type from a file name.
 *
 * Android's [MimeTypeMap] only knows the extensions baked into the platform, so a small
 * table covers the types this app actually receives (documents, archives, media) before
 * falling back to `application/octet-stream`. A wrong-but-generic type is safe: it only
 * affects the icon and which apps appear in the "Open with" chooser.
 */
object MimeTypes {
  const val FALLBACK: String = "application/octet-stream"

  private val OVERRIDES: Map<String, String> = mapOf(
    // Documents
    "pdf" to "application/pdf",
    "doc" to "application/msword",
    "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xls" to "application/vnd.ms-excel",
    "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "ppt" to "application/vnd.ms-powerpoint",
    "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "txt" to "text/plain",
    "csv" to "text/csv",
    "rtf" to "application/rtf",
    "epub" to "application/epub+zip",
    // Archives
    "zip" to "application/zip",
    "rar" to "application/vnd.rar",
    "7z" to "application/x-7z-compressed",
    "tar" to "application/x-tar",
    "gz" to "application/gzip",
    "bz2" to "application/x-bzip2",
    // Images
    "jpg" to "image/jpeg",
    "jpeg" to "image/jpeg",
    "png" to "image/png",
    "gif" to "image/gif",
    "webp" to "image/webp",
    "bmp" to "image/bmp",
    "heic" to "image/heic",
    "svg" to "image/svg+xml",
    // Video
    "mp4" to "video/mp4",
    "mkv" to "video/x-matroska",
    "avi" to "video/x-msvideo",
    "mov" to "video/quicktime",
    "webm" to "video/webm",
    "3gp" to "video/3gpp",
    // Audio
    "mp3" to "audio/mpeg",
    "wav" to "audio/wav",
    "ogg" to "audio/ogg",
    "flac" to "audio/flac",
    "m4a" to "audio/mp4",
    "aac" to "audio/aac",
    // Packages
    "apk" to "application/vnd.android.package-archive",
  )

  /** Returns a best-effort MIME type for [name]. Never returns null. */
  fun forName(name: String): String {
    val ext = name.substringAfterLast('.', "").lowercase()
    if (ext.isEmpty()) return FALLBACK
    OVERRIDES[ext]?.let { return it }
    return runCatching { MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) }
      .getOrNull()
      ?: FALLBACK
  }

  /**
   * True when [mime] is generic enough that Android has no meaningful handler. Used to
   * explain "no app can open this" instead of silently failing the intent.
   */
  fun isGeneric(mime: String?): Boolean =
    mime.isNullOrBlank() || mime == FALLBACK
}
