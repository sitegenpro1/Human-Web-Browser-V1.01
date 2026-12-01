package expo.modules.humanbridgeclient

import expo.modules.humanbridgeclient.protocol.Capability
import expo.modules.humanbridgeclient.protocol.ErrorCode
import expo.modules.humanbridgeclient.protocol.Frame
import expo.modules.humanbridgeclient.protocol.FrameType
import expo.modules.humanbridgeclient.protocol.Proto
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** Framing and payload encoding tests (all integers big-endian). */
class FramesTest {

  @Test
  fun `envelope counts the type byte in body length`() {
    val payload = byteArrayOf(0x0a, 0x0b, 0x0c) // 3 bytes
    val frame = Frame.encode(FrameType.PAIR_REQUEST, payload)
    // header(5) + payload(3)
    assertEquals(8, frame.size)
    // body length = 1 (type) + 3 (payload) = 4, big-endian in first 4 bytes
    val bodyLen = ((frame[0].toInt() and 0xFF) shl 24) or
      ((frame[1].toInt() and 0xFF) shl 16) or
      ((frame[2].toInt() and 0xFF) shl 8) or
      (frame[3].toInt() and 0xFF)
    assertEquals(4, bodyLen)
    assertEquals(FrameType.PAIR_REQUEST, frame[4].toInt() and 0xFF)
  }

  @Test
  fun `empty payload encodes body length of one`() {
    val frame = Frame.encode(FrameType.CLIENT_APPROVED)
    assertEquals(5, frame.size)
    assertEquals(1, (frame[0].toInt() and 0xFF) shl 24 or (frame[1].toInt() and 0xFF) shl 16 or (frame[2].toInt() and 0xFF) shl 8 or (frame[3].toInt() and 0xFF))
    assertEquals(FrameType.CLIENT_APPROVED, frame[4].toInt() and 0xFF)
  }

  @Test
  fun `header round-trips type and total length`() {
    val payload = ByteArray(100) { it.toByte() }
    val frame = Frame.encode(FrameType.SESSION_ESTABLISHED, payload)
    val header = frame.copyOfRange(0, 5)
    val (type, totalLen) = Frame.decodeHeader(header)
    assertEquals(FrameType.SESSION_ESTABLISHED, type)
    assertEquals(5 + 100, totalLen)
  }

  @Test
  fun `oversized body length is rejected before allocation`() {
    val header = ByteArray(5)
    val huge = Frame.MAX_BODY + 1
    header[0] = ((huge ushr 24) and 0xFF).toByte()
    header[1] = ((huge ushr 16) and 0xFF).toByte()
    header[2] = ((huge ushr 8) and 0xFF).toByte()
    header[3] = (huge and 0xFF).toByte()
    header[4] = FrameType.PAIR_REQUEST.toByte()
    assertThrows(Proto.LengthExceededException::class.java) { Frame.decodeHeader(header) }
  }

  @Test
  fun `pair request payload round-trips through the reader`() {
    val sessionId = ByteArray(16) { 1 }
    val credential = ByteArray(32) { 2 }
    val fingerprint = ByteArray(32) { 3 }
    val publicKey = ByteArray(91) { 4 }
    val nonce = ByteArray(32) { 5 }

    val payload = Frame.pairRequest(
      version = 1,
      sessionId = sessionId,
      credential = credential,
      deviceName = "Pixel 8",
      deviceFingerprint = fingerprint,
      publicKey = publicKey,
      clientNonce = nonce,
      capabilities = Capability.TEXT,
    )
    val r = Proto.Reader(payload)
    assertEquals(1L, r.u32())
    assertArrayEquals(sessionId, r.bytes())
    assertArrayEquals(credential, r.bytes())
    assertEquals("Pixel 8", r.str())
    assertArrayEquals(fingerprint, r.bytes())
    assertArrayEquals(publicKey, r.bytes())
    assertArrayEquals(nonce, r.bytes())
    assertEquals(Capability.TEXT.toLong(), r.u32())
    assertTrue(r.eof())
  }

  @Test
  fun `challenge, denied, error, and session payloads round-trip`() {
    val challenge = Frame.readChallenge(Proto.concat(Proto.bytes(ByteArray(32) { 9 }), Proto.bytes(ByteArray(32) { 8 })))
    assertEquals(32, challenge.serverNonce.size)
    assertEquals(32, challenge.pcFingerprint.size)

    val denied = Frame.readDenied(Proto.concat(Proto.u16(ErrorCode.BAD_SIGNATURE.toLong()), Proto.str("nope")))
    assertEquals(ErrorCode.BAD_SIGNATURE, denied.first)
    assertEquals("nope", denied.second)

    val err = Frame.readError(Proto.concat(Proto.u16(ErrorCode.BUSY.toLong()), Proto.str("busy")))
    assertEquals(ErrorCode.BUSY, err.first)

    val session = Frame.readSessionEstablished(Proto.concat(
      Proto.u32(300),
      Proto.u64(2_000_000_000L),
      Proto.u32(524288),
      Proto.u32(8_000_000),
      Proto.u32(Proto.MAX_TEXT_BYTES.toLong()),
      Proto.u32(Capability.TEXT.toLong()),
    ))
    assertEquals(300L, session.idleTimeoutSec)
    assertEquals(2_000_000_000L, session.maxFileBytes)
    assertEquals(524288L, session.chunkBytes)
    assertEquals(8_000_000L, session.windowBytes)
    assertEquals(Proto.MAX_TEXT_BYTES.toLong(), session.maxTextBytes)
    assertEquals(Capability.TEXT.toLong(), session.capabilities)
  }

  @Test
  fun `reader rejects truncated and over-long fields`() {
    val shortBytes = Proto.u32(10) // declares 10 bytes but none follow
    assertThrows(Proto.EOFException::class.java) { Proto.Reader(shortBytes).bytes() }

    val tooLong = Proto.concat(Proto.u32(Proto.MAX_TEXT_BYTES.toLong() + 1), ByteArray(10))
    assertThrows(Proto.LengthExceededException::class.java) { Proto.Reader(tooLong).str() }
  }
}
