package expo.modules.humanbridgeclient.protocol

/**
 * Frame envelope and the frame types used by the Phase 1 pairing handshake.
 *
 * Envelope: `[u32 body-length][u8 type][payload]` where `body-length = 1 +
 * payload.length` and is capped at `1 MiB + 4096`. All integers big-endian.
 *
 * Phase 1 implements only the pairing frames plus PING/PONG keepalive, ERROR
 * and BYE. File-transfer frames are intentionally not produced or consumed.
 */
object FrameType {
  const val PAIR_REQUEST: Int = 0x01
  const val PAIR_CHALLENGE: Int = 0x02
  const val PAIR_RESPONSE: Int = 0x03
  const val PAIR_APPROVED: Int = 0x04
  const val PAIR_DENIED: Int = 0x05
  const val CLIENT_APPROVED: Int = 0x06
  const val SESSION_ESTABLISHED: Int = 0x07
  const val TEXT: Int = 0x10
  const val FILE_OFFER: Int = 0x11
  const val FILE_ACCEPT: Int = 0x12
  const val FILE_REJECT: Int = 0x13
  const val FILE_DATA: Int = 0x14
  const val FILE_ACK: Int = 0x15
  const val FILE_COMPLETE: Int = 0x16
  const val FILE_RESULT: Int = 0x17
  const val CANCEL: Int = 0x18
  const val EXTEND: Int = 0x20
  const val PING: Int = 0x21
  const val PONG: Int = 0x22
  const val ERROR: Int = 0x30
  const val BYE: Int = 0x31
}

/** Session/transfer limits. Mirrors the Windows `ProtocolLimits` exactly. */
object Limits {
  /** Envelope MAX_BODY = 1 MiB + 4096 (matches Windows `MaxFrameBytes`). */
  const val MAX_FRAME_BYTES: Int = (1 shl 20) + 4096
  const val MAX_TEXT_BYTES: Int = 64 * 1024

  const val PAIRING_SECONDS: Long = 90L
  const val IDLE_SECONDS: Int = 60
  const val IDLE_WARN_SECONDS: Int = 15
  const val MAX_SESSION_MINUTES: Int = 240
  const val STALL_SECONDS: Int = 45

  const val MAX_FILE_BYTES: Long = 2L * 1024 * 1024 * 1024
  const val CHUNK_BYTES: Int = 512 * 1024
  const val WINDOW_BYTES: Int = 8 * 1024 * 1024
  const val ACK_THRESHOLD_BYTES: Long = 4L * 1024 * 1024
  const val MAX_UNDECIDED_OFFERS: Int = 16

  const val TEXT_RATE_COUNT: Int = 120
  const val TEXT_RATE_WINDOW_SECONDS: Int = 10

  /** Android allocates transfer ids `< PC_TRANSFER_ID_BASE`; PC allocates `>=`. */
  const val PC_TRANSFER_ID_BASE: Long = 0x80000000L
}

/** Protocol violation carrying a wire error code (mirrors Windows `ProtocolException`). */
class ProtocolException(val code: Int, message: String) : Exception(message)

/** Capabilities advertised in PAIR_REQUEST. Phase 1 advertises Text only. */
object Capability {
  const val TEXT: Int = 0x01
  const val FILES: Int = 0x02
}

/** Error codes carried by ERROR / PAIR_DENIED, per the protocol's table. */
object ErrorCode {
  const val INVALID_CREDENTIAL: Int = 0x0100
  const val CREDENTIAL_EXPIRED: Int = 0x0101
  const val CREDENTIAL_REPLAYED: Int = 0x0102
  const val BAD_SIGNATURE: Int = 0x0103
  const val DEVICE_REVOKED: Int = 0x0104
  const val NOT_PAIRED: Int = 0x0105
  const val PROTOCOL_VIOLATION: Int = 0x0106
  const val MESSAGE_TOO_LARGE: Int = 0x0107
  const val INVALID_FILE_NAME: Int = 0x0108
  const val HASH_MISMATCH: Int = 0x0109
  const val SIZE_EXCEEDED: Int = 0x010A
  const val BUSY: Int = 0x010B
  const val APPROVAL_TIMEOUT: Int = 0x010C
  const val UNKNOWN_TRANSFER: Int = 0x010D
  const val INTERNAL_ERROR: Int = 0x01FF
}

object Frame {
  /** body = 1 + payload; maximum body size the protocol allows. */
  const val MAX_BODY = (1 shl 20) + 4096
  private const val HEADER = 5

  /** Encodes a full frame: `u32 body-length ‖ u8 type ‖ payload`. */
  fun encode(type: Int, payload: ByteArray = ByteArray(0)): ByteArray {
    val bodyLen = 1 + payload.size
    require(bodyLen <= MAX_BODY) { "frame body exceeds maximum" }
    val out = ByteArray(HEADER + payload.size)
    out[0] = ((bodyLen ushr 24) and 0xFF).toByte()
    out[1] = ((bodyLen ushr 16) and 0xFF).toByte()
    out[2] = ((bodyLen ushr 8) and 0xFF).toByte()
    out[3] = (bodyLen and 0xFF).toByte()
    out[4] = type.toByte()
    System.arraycopy(payload, 0, out, HEADER, payload.size)
    return out
  }

  /**
   * Decodes the 5-byte header from the front of a stream buffer. Returns the
   * frame type and the total frame size (header + payload) to read next.
   *
   * @throws LengthExceededException if the declared body exceeds [MAX_BODY]
   *   (a hostile or desynchronised peer), so we never allocate per its claim.
   */
  fun decodeHeader(header: ByteArray): Pair<Int, Int> {
    if (header.size < HEADER) throw IllegalArgumentException("need 5 header bytes")
    val bodyLen = ((header[0].toInt() and 0xFF) shl 24) or
      ((header[1].toInt() and 0xFF) shl 16) or
      ((header[2].toInt() and 0xFF) shl 8) or
      (header[3].toInt() and 0xFF)
    if (bodyLen < 1) throw IllegalArgumentException("body length must be at least 1")
    if (bodyLen > MAX_BODY) throw Proto.LengthExceededException()
    val type = header[4].toInt() and 0xFF
    return Pair(type, HEADER + (bodyLen - 1))
  }

  // ---- specific payload builders/readers used by the handshake ----

  /**
   * PAIR_REQUEST payload:
   * `u32 version ‖ bytes sessionId ‖ bytes credential ‖ str deviceName ‖
   *  bytes deviceFingerprint ‖ bytes publicKey ‖ bytes clientNonce ‖
   *  u32 capabilities`.
   */
  fun pairRequest(
    version: Int,
    sessionId: ByteArray,
    credential: ByteArray,
    deviceName: String,
    deviceFingerprint: ByteArray,
    publicKey: ByteArray,
    clientNonce: ByteArray,
    capabilities: Int,
  ): ByteArray = Proto.concat(
    Proto.u32(version.toLong()),
    Proto.bytes(sessionId),
    Proto.bytes(credential),
    Proto.str(deviceName),
    Proto.bytes(deviceFingerprint),
    Proto.bytes(publicKey),
    Proto.bytes(clientNonce),
    Proto.u32(capabilities.toLong()),
  )

  data class Challenge(val serverNonce: ByteArray, val pcFingerprint: ByteArray)

  /** Reads PAIR_CHALLENGE: `bytes serverNonce ‖ bytes pcFingerprint`. */
  fun readChallenge(payload: ByteArray): Challenge {
    val r = Proto.Reader(payload)
    val serverNonce = r.bytes()
    val pcFingerprint = r.bytes()
    return Challenge(serverNonce, pcFingerprint)
  }

  /** PAIR_RESPONSE payload: `bytes signature` (64-byte IEEE P1363). */
  fun pairResponse(signature: ByteArray): ByteArray = Proto.bytes(signature)

  /** PAIR_DENIED payload: `u16 code ‖ str message`. */
  fun readDenied(payload: ByteArray): Pair<Int, String> {
    val r = Proto.Reader(payload)
    val code = r.u16()
    val message = r.str()
    return Pair(code, message)
  }

  data class SessionParams(
    val idleTimeoutSec: Long,
    val maxFileBytes: Long,
    val chunkBytes: Long,
    val windowBytes: Long,
    val maxTextBytes: Long,
    val capabilities: Long,
  )

  /**
   * Reads SESSION_ESTABLISHED:
   * `u32 idleTimeoutSec ‖ u64 maxFileBytes ‖ u32 chunkBytes ‖ u32 windowBytes ‖
   *  u32 maxTextBytes ‖ u32 capabilities`.
   */
  fun readSessionEstablished(payload: ByteArray): SessionParams {
    val r = Proto.Reader(payload)
    return SessionParams(
      idleTimeoutSec = r.u32(),
      maxFileBytes = r.u64(),
      chunkBytes = r.u32(),
      windowBytes = r.u32(),
      maxTextBytes = r.u32(),
      capabilities = r.u32(),
    )
  }

  /** ERROR payload: `u16 code ‖ str message`. */
  fun readError(payload: ByteArray): Pair<Int, String> {
    val r = Proto.Reader(payload)
    val code = r.u16()
    val message = r.str()
    return Pair(code, message)
  }

  /** BYE payload: `str reason`. */
  fun readBye(payload: ByteArray): String = Proto.Reader(payload).str()
}
