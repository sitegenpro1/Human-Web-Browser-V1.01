package expo.modules.humanbridgeclient.util

import expo.modules.humanbridgeclient.protocol.ErrorCode
import expo.modules.humanbridgeclient.protocol.Limits
import expo.modules.humanbridgeclient.protocol.ProtocolException
import java.io.File

/** Mirrors the PC receiver rules: strip paths/control chars, cap at 200 UTF-8 bytes. */
object FileNameSanitizer {
  private const val MAX_BYTES = 200
  private val RESERVED = setOf(
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
  )
  private const val INVALID = "<>:\"/\\|?*"

  fun sanitize(rawName: String?): String {
    if (rawName.isNullOrBlank()) throw ProtocolException(ErrorCode.INVALID_FILE_NAME, "File name is empty.")
    var name = rawName.replace('\\', '/')
    val slash = name.lastIndexOf('/')
    if (slash >= 0) name = name.substring(slash + 1)

    val sb = StringBuilder(name.length)
    for (ch in name) {
      if (ch.code < 0x20 || ch.code == 0x7F) continue
      if (INVALID.contains(ch)) continue
      sb.append(ch)
    }
    name = sb.toString().trim().trim('.').trim()
    if (name.isEmpty() || name == "." || name == "..") {
      throw ProtocolException(ErrorCode.INVALID_FILE_NAME, "File name is invalid.")
    }

    val dot = name.indexOf('.')
    val stem = if (dot > 0) name.substring(0, dot) else name
    if (RESERVED.contains(stem.trimEnd(' ').uppercase())) {
      throw ProtocolException(ErrorCode.INVALID_FILE_NAME, "File name is reserved.")
    }

    val bytes = name.toByteArray(Charsets.UTF_8)
    if (bytes.size > MAX_BYTES) {
      var ext = name.substringAfterLast('.', "")
      ext = if (ext.isEmpty()) "" else ".$ext"
      if (ext.toByteArray(Charsets.UTF_8).size > 16) ext = ""
      val allowed = MAX_BYTES - ext.toByteArray(Charsets.UTF_8).size
      val base = name.substringBeforeLast('.', name)
      val trimmed = StringBuilder()
      var used = 0
      for (ch in base) {
        val size = ch.toString().toByteArray(Charsets.UTF_8).size
        if (used + size > allowed) break
        trimmed.append(ch)
        used += size
      }
      name = trimmed.toString().trimEnd(' ', '.') + ext
      if (name.isBlank()) throw ProtocolException(ErrorCode.INVALID_FILE_NAME, "File name is invalid.")
    }
    return name
  }

  fun uniqueFile(directory: File, sanitizedName: String): File {
    val candidate = File(directory, sanitizedName)
    if (!candidate.exists()) return candidate
    val stem = sanitizedName.substringBeforeLast('.', sanitizedName)
    val ext = if (sanitizedName.contains('.')) ".${sanitizedName.substringAfterLast('.')}" else ""
    for (i in 1 until 10_000) {
      val next = File(directory, "$stem ($i)$ext")
      if (!next.exists()) return next
    }
    throw java.io.IOException("Could not allocate a unique destination file name.")
  }
}

/** Sliding-window text limiter: 120 messages per 10 seconds. */
class TextRateLimiter(
  private val limit: Int = Limits.TEXT_RATE_COUNT,
  windowSeconds: Int = Limits.TEXT_RATE_WINDOW_SECONDS,
) {
  private val windowMillis = windowSeconds * 1000L
  private val timestamps = ArrayDeque<Long>()

  @Synchronized
  fun tryAcquire(nowMillis: Long = System.currentTimeMillis()): Boolean {
    while (timestamps.isNotEmpty() && nowMillis - timestamps.first() >= windowMillis) {
      timestamps.removeFirst()
    }
    if (timestamps.size >= limit) return false
    timestamps.addLast(nowMillis)
    return true
  }
}