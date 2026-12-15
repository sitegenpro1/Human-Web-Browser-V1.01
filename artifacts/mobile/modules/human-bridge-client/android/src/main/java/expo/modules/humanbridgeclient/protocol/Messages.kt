package expo.modules.humanbridgeclient.protocol

import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets

/**
 * Session/transfer frame builders and strict parsers (Phase 2).
 *
 * Every payload layout here matches the Windows `Messages.cs` exactly. All
 * integers big-endian; `str` is UTF-8 with a `u32` length prefix and is decoded
 * strictly (malformed input is rejected, never silently replaced). Parsers
 * enforce that the payload is fully consumed (no trailing bytes).
 *
 * Sensitive values are never logged by the callers of these helpers.
 */
/**
 * A decoded wire frame value: a frame type plus its payload bytes. The envelope
 * `[u32 body-length][u8 type][payload]` wraps this on the wire (see `Frame.encode`).
 */
data class WireFrame(val type: Int, val payload: ByteArray) {
  companion object {
    fun empty(type: Int) = WireFrame(type, ByteArray(0))
  }
}

object SessionMessages {

  // ---- TEXT 0x10: {u32 id, str text} ----

  fun text(id: Long, text: String, maxTextBytes: Int): ByteArray =
    Proto.concat(Proto.u32(id), strictStr(text, maxTextBytes))

  data class TextMsg(val id: Long, val text: String)

  fun parseText(payload: ByteArray, maxTextBytes: Int): TextMsg {
    val r = Proto.Reader(payload)
    val id = r.u32()
    val text = strictReadStr(r, maxTextBytes)
    expectEnd(r)
    return TextMsg(id, text)
  }

  // ---- FILE_OFFER 0x11: {u32 tid, str name(512), u64 size, bytes sha256(32)} ----

  fun fileOffer(transferId: Long, name: String, size: Long, sha256: ByteArray): ByteArray =
    Proto.concat(Proto.u32(transferId), strictStr(name, 512), Proto.u64(size), Proto.bytes(sha256))

  data class FileOffer(val transferId: Long, val name: String, val size: Long, val sha256: ByteArray)

  fun parseFileOffer(payload: ByteArray): FileOffer {
    val r = Proto.Reader(payload)
    val tid = r.u32()
    val name = strictReadStr(r, 512)
    val size = r.u64()
    val sha = r.bytes()
    expectEnd(r)
    // u64 decodes to Long: anything above 2^63 arrives negative. Reject it here so
    // no code path downstream ever sees a negative expected size.
    if (size < 0) throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Invalid file size.")
    if (sha.size != 32) throw ProtocolException(ErrorCode.HASH_MISMATCH, "Invalid file hash length.")
    return FileOffer(tid, name, size, sha)
  }

  // ---- bare u32 frames: FILE_ACCEPT 0x12, FILE_COMPLETE 0x16 ----

  fun u32(type: Int, value: Long): ByteArray = Proto.u32(value)

  fun parseU32(payload: ByteArray): Long {
    val r = Proto.Reader(payload)
    val v = r.u32()
    expectEnd(r)
    return v
  }

  // ---- FILE_REJECT 0x13: {u32 tid, u16 code} ----

  fun fileReject(transferId: Long, code: Int): ByteArray =
    Proto.concat(Proto.u32(transferId), Proto.u16(code))

  fun parseFileReject(payload: ByteArray): Pair<Long, Int> {
    val r = Proto.Reader(payload)
    val tid = r.u32()
    val code = r.u16()
    expectEnd(r)
    return tid to code
  }

  // ---- FILE_DATA 0x14: raw {u32 tid, u32 idx, u32 len, raw[len]} (no length prefix) ----

  fun fileData(transferId: Long, index: Long, data: ByteArray, offset: Int, length: Int): ByteArray {
    val payload = ByteArray(12 + length)
    payload[0] = ((transferId ushr 24) and 0xFF).toByte()
    payload[1] = ((transferId ushr 16) and 0xFF).toByte()
    payload[2] = ((transferId ushr 8) and 0xFF).toByte()
    payload[3] = (transferId and 0xFF).toByte()
    payload[4] = ((index ushr 24) and 0xFF).toByte()
    payload[5] = ((index ushr 16) and 0xFF).toByte()
    payload[6] = ((index ushr 8) and 0xFF).toByte()
    payload[7] = (index and 0xFF).toByte()
    payload[8] = ((length ushr 24) and 0xFF).toByte()
    payload[9] = ((length ushr 16) and 0xFF).toByte()
    payload[10] = ((length ushr 8) and 0xFF).toByte()
    payload[11] = (length and 0xFF).toByte()
    System.arraycopy(data, offset, payload, 12, length)
    return payload
  }

  data class FileData(val transferId: Long, val index: Long, val data: ByteArray)

  fun parseFileData(payload: ByteArray, maxChunk: Int): FileData {
    if (payload.size < 12) throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Truncated file data.")
    val tid = u32At(payload, 0)
    val index = u32At(payload, 4)
    val declared = u32At(payload, 8)
    if (declared > maxChunk || declared != (payload.size - 12).toLong()) {
      throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "File data length invalid.")
    }
    val data = payload.copyOfRange(12, payload.size)
    return FileData(tid, index, data)
  }

  // ---- FILE_ACK 0x15: {u32 tid, u64 received} ----

  fun fileAck(transferId: Long, received: Long): ByteArray =
    Proto.concat(Proto.u32(transferId), Proto.u64(received))

  fun parseFileAck(payload: ByteArray): Pair<Long, Long> {
    val r = Proto.Reader(payload)
    val tid = r.u32()
    val received = r.u64()
    expectEnd(r)
    return tid to received
  }

  // ---- FILE_RESULT 0x17: {u32 tid, u8 ok, u16 code, str msg(512)} ----

  fun fileResult(transferId: Long, ok: Boolean, code: Int, message: String): ByteArray =
    Proto.concat(Proto.u32(transferId), Proto.u8(if (ok) 1 else 0), Proto.u16(code), strictStr(message, 512))

  data class FileResult(val transferId: Long, val ok: Boolean, val code: Int, val message: String)

  fun parseFileResult(payload: ByteArray): FileResult {
    val r = Proto.Reader(payload)
    val tid = r.u32()
    val ok = r.u8() != 0
    val code = r.u16()
    val message = strictReadStr(r, 512)
    expectEnd(r)
    return FileResult(tid, ok, code, message)
  }

  // ---- CANCEL 0x18: {u32 tid, str reason(256)} ----

  fun cancel(transferId: Long, reason: String): ByteArray =
    Proto.concat(Proto.u32(transferId), strictStr(reason, 256))

  fun parseCancel(payload: ByteArray): Pair<Long, String> {
    val r = Proto.Reader(payload)
    val tid = r.u32()
    val reason = strictReadStr(r, 256)
    expectEnd(r)
    return tid to reason
  }

  // ---- ERROR 0x30: {u16 code, str msg(256)} ----

  fun error(code: Int, message: String): ByteArray =
    Proto.concat(Proto.u16(code), strictStr(message, 256))

  fun parseError(payload: ByteArray): Pair<Int, String> {
    val r = Proto.Reader(payload)
    val code = r.u16()
    val message = strictReadStr(r, 256)
    expectEnd(r)
    return code to message
  }

  // ---- BYE 0x31: {str reason(256)} ----

  fun bye(reason: String): ByteArray = strictStr(reason, 256)

  fun parseBye(payload: ByteArray): String {
    val r = Proto.Reader(payload)
    val reason = strictReadStr(r, 256)
    expectEnd(r)
    return reason
  }

  // ---- helpers ----

  private fun u32At(b: ByteArray, off: Int): Long =
    ((b[off].toInt() and 0xFF).toLong() shl 24) or
      ((b[off + 1].toInt() and 0xFF).toLong() shl 16) or
      ((b[off + 2].toInt() and 0xFF).toLong() shl 8) or
      (b[off + 3].toInt() and 0xFF).toLong()

  /** Encodes a strictly-sized UTF-8 string with a `u32` length prefix. */
  private fun strictStr(s: String, maxBytes: Int): ByteArray {
    val utf8 = s.toByteArray(StandardCharsets.UTF_8)
    if (utf8.size > maxBytes) throw ProtocolException(ErrorCode.MESSAGE_TOO_LARGE, "String exceeds limit.")
    return Proto.bytes(utf8)
  }

  /** Reads a `u32`-prefixed UTF-8 string, rejecting malformed UTF-8. */
  private fun strictReadStr(r: Proto.Reader, maxBytes: Int): String {
    val raw = r.bytes(maxBytes)
    return try {
      val decoder = StandardCharsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
      decoder.decode(java.nio.ByteBuffer.wrap(raw)).toString()
    } catch (e: CharacterCodingException) {
      throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Invalid UTF-8 string.")
    }
  }

  private fun expectEnd(r: Proto.Reader) {
    if (!r.eof()) throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Trailing bytes in frame.")
  }
}