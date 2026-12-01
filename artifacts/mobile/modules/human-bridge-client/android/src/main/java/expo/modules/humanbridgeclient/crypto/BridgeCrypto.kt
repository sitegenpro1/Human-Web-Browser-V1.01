package expo.modules.humanbridgeclient.crypto

import expo.modules.humanbridgeclient.protocol.Proto
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/**
 * Pure cryptographic helpers shared by the pairing handshake.
 *
 * These mirror the exact wire encodings the Windows `HumanBridge.Core` expects:
 * raw X.509 SubjectPublicKeyInfo for public keys, SHA-256 over the SPKI bytes
 * for fingerprints, and IEEE P1363 fixed-field signatures.
 */
object BridgeCrypto {
  const val P256_SPKI_LEN = 91
  val P256_SPKI_PREFIX = byteArrayOf(0x30, 0x59, 0x30, 0x13, 0x06, 0x07)

  /** SHA-256 of [data]. */
  fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

  /**
   * Device fingerprint = SHA-256 over the raw SPKI bytes exactly as sent on the
   * wire (not a re-export). Returns the 32 raw bytes.
   */
  fun fingerprint(publicKeySpki: ByteArray): ByteArray = sha256(publicKeySpki)

  /**
   * True when [spki] is a P-256 SubjectPublicKeyInfo: exactly 91 bytes and
   * starting with the DER SEQUENCE/OID prefix `30 59 30 13 06 07 …`.
   */
  fun isP256Spki(spki: ByteArray): Boolean {
    if (spki.size != P256_SPKI_LEN) return false
    for (i in P256_SPKI_PREFIX.indices) {
      if (spki[i] != P256_SPKI_PREFIX[i]) return false
    }
    return true
  }

  /**
   * Re-derives the [PublicKey] from a full SPKI DER blob. Used by tests to round
   * trip the key we export.
   */
  fun decodeSpki(spki: ByteArray): PublicKey {
    val factory = KeyFactory.getInstance("EC")
    return factory.generatePublic(X509EncodedKeySpec(spki))
  }

  /**
   * Signs [data] with [privateKey] using ECDSA/SHA-256 and returns the signature
   * as IEEE P1363 fixed-field concatenation (64-byte `r ‖ s` for P-256).
   *
   * The JVM/Android `Signature` produces a DER-encoded (ASN.1 SEQUENCE) signature,
   * so we convert it — the server verifies with .NET's default `ECDsa.VerifyData`,
   * which expects P1363, and a DER signature would be rejected as BadSignature.
   */
  fun signP1363(privateKey: java.security.PrivateKey, data: ByteArray): ByteArray {
    val signer = Signature.getInstance("SHA256withECDSA")
    signer.initSign(privateKey)
    signer.update(data)
    val der = signer.sign()
    return derToP1363(der)
  }

  /**
   * Converts a DER-encoded ECDSA signature (ASN.1 `SEQUENCE { r INTEGER, s INTEGER }`)
   * into the IEEE P1363 fixed-field form: `r ‖ s`, each component big-endian and
   * left-zero-padded to [fieldLen] bytes.
   *
   * Leading zero bytes are the correct padding (not trimmed to zero-length), so a
   * component with its high bit set is preserved as a full [fieldLen]-byte field.
   */
  fun derToP1363(der: ByteArray, fieldLen: Int = 32): ByteArray {
    // Minimal DER parse: SEQUENCE, two INTEGERs.
    var i = 0
    if (der[i++] != 0x30.toByte()) throw IllegalArgumentException("not a DER sequence")
    val seqLen = der[i++].toInt() and 0xFF
    if (seqLen and 0x80 != 0) throw IllegalArgumentException("unsupported long-form length")
    val end = i + seqLen
    if (end > der.size) throw IllegalArgumentException("truncated DER")

    fun readInt(): ByteArray {
      if (i >= end) throw IllegalArgumentException("truncated DER integer")
      if (der[i++] != 0x02.toByte()) throw IllegalArgumentException("expected INTEGER tag")
      var len = der[i++].toInt() and 0xFF
      if (len and 0x80 != 0) throw IllegalArgumentException("unsupported integer length")
      if (i + len > end) throw IllegalArgumentException("integer overruns sequence")
      // Strip a single leading 0x00 sign byte if present.
      var start = i
      if (len > 0 && der[start] == 0x00.toByte()) {
        start++
        len--
      }
      i += len
      if (len > fieldLen) throw IllegalArgumentException("integer longer than field")
      val out = ByteArray(fieldLen)
      // Left-pad with zeros into a fieldLen-wide big-endian field.
      System.arraycopy(der, start, out, fieldLen - len, len)
      return out
    }

    val r = readInt()
    val s = readInt()
    return r + s
  }

  /**
   * Builds `PairSignaturePayload`:
   * `"HBPAIR1" ‖ sessionId[16] ‖ clientNonce[32] ‖ serverNonce[32] ‖
   *  pcFingerprint[32] ‖ SHA-256(credential)[32]`.
   *
   * The device signs this exact byte string with ECDSA-SHA256.
   */
  fun pairSignaturePayload(
    sessionId: ByteArray,
    clientNonce: ByteArray,
    serverNonce: ByteArray,
    pcFingerprint: ByteArray,
    credential: ByteArray,
  ): ByteArray {
    require(sessionId.size == 16) { "sessionId must be 16 bytes" }
    require(clientNonce.size == 32) { "clientNonce must be 32 bytes" }
    require(serverNonce.size == 32) { "serverNonce must be 32 bytes" }
    require(pcFingerprint.size == 32) { "pcFingerprint must be 32 bytes" }
    require(credential.size == 32) { "credential must be 32 bytes" }
    return Proto.concat(
      "HBPAIR1".toByteArray(Charsets.US_ASCII),
      sessionId,
      clientNonce,
      serverNonce,
      pcFingerprint,
      sha256(credential),
    )
  }

  /**
   * Constant-time equality for secret material (pairing credential, fingerprints).
   * Prevents timing side channels on comparisons.
   */
  fun fixedTimeEquals(a: ByteArray, b: ByteArray): Boolean {
    if (a.size != b.size) return false
    var result = 0
    for (i in a.indices) result = result or (a[i].toInt() xor b[i].toInt())
    return result == 0
  }
}
