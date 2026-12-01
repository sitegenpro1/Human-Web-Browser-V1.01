package expo.modules.humanbridgeclient.protocol

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

/**
 * Big-endian primitive encoding/decoding matching the Windows `ProtoWriter`/
 * `ProtoReader`. All integers are big-endian; `bytes` carry a `u32` length
 * prefix; `str` is UTF-8 bytes with a `u32` length prefix.
 */
object Proto {
  const val MAX_TEXT_BYTES = 1 shl 20 // 1 MiB

  // ---- writers ----

  fun u8(v: Int): ByteArray = byteArrayOf(v.toByte())

  fun u16(v: Int): ByteArray = ByteBuffer.allocate(2).putShort(v.toShort()).array()

  fun u32(v: Long): ByteArray = ByteBuffer.allocate(4).putInt(v.toInt()).array()

  fun u64(v: Long): ByteArray = ByteBuffer.allocate(8).putLong(v).array()

  /** `u32` length prefix + raw bytes. */
  fun bytes(b: ByteArray): ByteArray {
    val out = ByteArrayOutputStream(4 + b.size)
    out.write(u32(b.size.toLong()))
    out.write(b)
    return out.toByteArray()
  }

  /** `bytes` of UTF-8, bounded by [MAX_TEXT_BYTES]. */
  fun str(s: String): ByteArray = bytes(s.toByteArray(Charsets.UTF_8))

  fun concat(vararg parts: ByteArray): ByteArray {
    val out = ByteArrayOutputStream(parts.sumOf { it.size })
    for (p in parts) out.write(p)
    return out.toByteArray()
  }

  // ---- reader ----

  /**
   * Cursor over a frame payload. Bounds-checked; [EOFException] is thrown if a
   * read would run past the end (a malformed peer frame).
   */
  class Reader(private val buf: ByteArray, private var pos: Int = 0) {
    val remaining: Int get() = buf.size - pos

    private fun need(n: Int) {
      if (n < 0 || pos + n > buf.size) throw EOFException()
    }

    fun u8(): Int {
      need(1)
      return buf[pos++].toInt() and 0xFF
    }

    fun u16(): Int {
      need(2)
      val v = ((buf[pos].toInt() and 0xFF) shl 8) or (buf[pos + 1].toInt() and 0xFF)
      pos += 2
      return v
    }

    fun u32(): Long {
      need(4)
      var v = 0L
      for (i in 0 until 4) v = (v shl 8) or (buf[pos + i].toLong() and 0xFF)
      pos += 4
      return v
    }

    fun u64(): Long {
      need(8)
      var v = 0L
      for (i in 0 until 8) v = (v shl 8) or (buf[pos + i].toLong() and 0xFF)
      pos += 8
      return v
    }

    /** Reads a `u32`-prefixed byte string. Rejects lengths beyond the buffer. */
    fun bytes(maxLen: Int = Int.MAX_VALUE): ByteArray {
      val len = u32()
      if (len < 0 || len > remaining) throw EOFException()
      if (len > maxLen) throw LengthExceededException()
      val out = buf.copyOfRange(pos, pos + len.toInt())
      pos += len.toInt()
      return out
    }

    /** Reads a `u32`-prefixed UTF-8 string bounded by [Proto.MAX_TEXT_BYTES]. */
    fun str(): String {
      val raw = bytes(MAX_TEXT_BYTES)
      return String(raw, Charsets.UTF_8)
    }

    /** Reads exactly [n] raw bytes (no length prefix). */
    fun raw(n: Int): ByteArray {
      need(n)
      val out = buf.copyOfRange(pos, pos + n)
      pos += n
      return out
    }

    fun eof(): Boolean = pos >= buf.size
  }

  class EOFException : Exception("frame payload ended unexpectedly")

  class LengthExceededException : Exception("declared length exceeds protocol maximum")
}
