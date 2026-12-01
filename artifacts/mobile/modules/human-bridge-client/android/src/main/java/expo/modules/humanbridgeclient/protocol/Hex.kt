package expo.modules.humanbridgeclient.protocol

/**
 * Lowercase-hex helpers. The protocol requires `sid`/`cred`/`pc`/`tls` to be
 * lowercase hex with no `0x` prefix and no base64. Anything else is rejected.
 */
object Hex {
  private val LOWER_HEX = "0123456789abcdef".toCharArray()

  fun encode(bytes: ByteArray): String {
    val out = CharArray(bytes.size * 2)
    var i = 0
    for (b in bytes) {
      val v = b.toInt() and 0xFF
      out[i++] = LOWER_HEX[v ushr 4]
      out[i++] = LOWER_HEX[v and 0x0F]
    }
    return String(out)
  }

  /**
   * Decodes [hex], requiring strict lowercase-hex and an exact [expectedBytes]
   * length when provided. Returns null on any mismatch (never throws).
   */
  fun decodeStrict(hex: String, expectedBytes: Int? = null): ByteArray? {
    if (hex.length % 2 != 0) return null
    if (expectedBytes != null && hex.length != expectedBytes * 2) return null
    val out = ByteArray(hex.length / 2)
    for (i in out.indices) {
      val hi = nibble(hex[2 * i]) ?: return null
      val lo = nibble(hex[2 * i + 1]) ?: return null
      out[i] = ((hi shl 4) or lo).toByte()
    }
    return out
  }

  private fun nibble(c: Char): Int? = when (c) {
    in '0'..'9' -> c - '0'
    in 'a'..'f' -> c - 'a' + 10
    else -> null // uppercase, '0x', whitespace, base64 all fail here
  }
}
