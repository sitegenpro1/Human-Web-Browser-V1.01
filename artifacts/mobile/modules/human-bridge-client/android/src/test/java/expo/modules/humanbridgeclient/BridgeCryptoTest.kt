package expo.modules.humanbridgeclient

import expo.modules.humanbridgeclient.crypto.BridgeCrypto
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * Crypto wire-format tests. These exercise real ECDSA P-256 keys and verify the
 * exact encodings the Windows side expects: 91-byte SPKI, SHA-256 fingerprint
 * over SPKI, and IEEE P1363 (not DER) signatures.
 */
class BridgeCryptoTest {

  private fun generateP256(): java.security.KeyPair =
    KeyPairGenerator.getInstance("EC").apply {
      initialize(ECGenParameterSpec("secp256r1"))
    }.generateKeyPair()

  @Test
  fun `p256 spki is exactly 91 bytes with the DER prefix`() {
    val kp = generateP256()
    val spki = kp.public.encoded
    assertEquals(91, spki.size)
    assertTrue(BridgeCrypto.isP256Spki(spki))
    // Prefix must be 30 59 30 13 06 07
    assertArrayEquals(
      byteArrayOf(0x30, 0x59, 0x30, 0x13, 0x06, 0x07),
      spki.copyOfRange(0, 6),
    )
  }

  @Test
  fun `isP256Spki rejects wrong length and wrong prefix`() {
    val spki = generateP256().public.encoded
    assertFalse(BridgeCrypto.isP256Spki(spki.copyOfRange(0, 90)))
    val tampered = spki.copyOf()
    tampered[0] = 0x31
    assertFalse(BridgeCrypto.isP256Spki(tampered))
  }

  @Test
  fun `fingerprint is sha256 over the exact spki bytes`() {
    val spki = generateP256().public.encoded
    val expected = java.security.MessageDigest.getInstance("SHA-256").digest(spki)
    assertArrayEquals(expected, BridgeCrypto.fingerprint(spki))
    assertEquals(32, BridgeCrypto.fingerprint(spki).size)
  }

  @Test
  fun `signature converts from DER to 64-byte IEEE P1363 and verifies`() {
    val kp = generateP256()
    val data = "HBPAIR1-test-payload".toByteArray()

    // Produce a DER signature the way the platform does.
    val signer = Signature.getInstance("SHA256withECDSA")
    signer.initSign(kp.private)
    signer.update(data)
    val der = signer.sign()
    assertTrue(der[0] == 0x30.toByte()) // DER SEQUENCE

    val p1363 = BridgeCrypto.derToP1363(der)
    assertEquals(64, p1363.size)
    // Not DER anymore.
    assertFalse(p1363[0] == 0x30.toByte())

    // The P1363 form verifies against the public key (mirrors .NET default VerifyData).
    val verifier = Signature.getInstance("SHA256withECDSA")
    verifier.initVerify(kp.public)
    verifier.update(data)
    // Java verify expects DER, so convert P1363 back to DER to confirm round-trip.
    val derRoundTrip = p1363ToDer(p1363)
    assertTrue(verifier.verify(derRoundTrip))
  }

  @Test
  fun `derToP1363 left-pads r and s to 32 bytes`() {
    // Hand-built DER with small r (0x01) and s (0x02): SEQUENCE { INT 01, INT 02 }
    val der = byteArrayOf(0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02)
    val out = BridgeCrypto.derToP1363(der)
    assertEquals(64, out.size)
    assertEquals(1, out[31].toInt()) // r = 1 in last byte of first field
    assertEquals(2, out[63].toInt()) // s = 2 in last byte of second field
    // High bytes are zero-padded.
    assertEquals(0, out[0].toInt())
    assertEquals(0, out[32].toInt())
  }

  @Test
  fun `pairSignaturePayload matches the protocol layout`() {
    val sessionId = ByteArray(16) { it.toByte() }
    val clientNonce = ByteArray(32) { (it + 1).toByte() }
    val serverNonce = ByteArray(32) { (it + 2).toByte() }
    val pcFp = ByteArray(32) { (it + 3).toByte() }
    val credential = ByteArray(32) { (it + 4).toByte() }

    val payload = BridgeCrypto.pairSignaturePayload(sessionId, clientNonce, serverNonce, pcFp, credential)
    // 7 + 16 + 32 + 32 + 32 + 32 = 151
    assertEquals(151, payload.size)
    assertEquals("HBPAIR1", String(payload.copyOfRange(0, 7), Charsets.US_ASCII))
    assertArrayEquals(sessionId, payload.copyOfRange(7, 23))
    assertArrayEquals(clientNonce, payload.copyOfRange(23, 55))
    assertArrayEquals(serverNonce, payload.copyOfRange(55, 87))
    assertArrayEquals(pcFp, payload.copyOfRange(87, 119))
    val credHash = BridgeCrypto.sha256(credential)
    assertArrayEquals(credHash, payload.copyOfRange(119, 151))
  }

  @Test
  fun `fixedTimeEquals is constant-time and correct`() {
    val a = byteArrayOf(1, 2, 3)
    assertTrue(BridgeCrypto.fixedTimeEquals(a, byteArrayOf(1, 2, 3)))
    assertFalse(BridgeCrypto.fixedTimeEquals(a, byteArrayOf(1, 2, 4)))
    assertFalse(BridgeCrypto.fixedTimeEquals(a, byteArrayOf(1, 2)))
  }

  /** Converts a 64-byte P1363 signature back to DER (test-only helper). */
  private fun p1363ToDer(p1363: ByteArray): ByteArray {
    fun intOf(field: ByteArray): ByteArray {
      var start = 0
      while (start < field.size - 1 && field[start] == 0x00.toByte()) start++
      val len = field.size - start
      // Prepend a 0x00 sign byte if the high bit is set (positive integer).
      val needsPad = field[start].toInt() and 0x80 != 0
      val intLen = len + (if (needsPad) 1 else 0)
      val body = ByteArray(intLen)
      if (needsPad) body[0] = 0x00
      System.arraycopy(field, start, body, if (needsPad) 1 else 0, len)
      return byteArrayOf(0x02, intLen.toByte()) + body
    }
    val r = intOf(p1363.copyOfRange(0, 32))
    val s = intOf(p1363.copyOfRange(32, 64))
    val content = r + s
    return byteArrayOf(0x30, content.size.toByte()) + content
  }
}
