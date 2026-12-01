package expo.modules.humanbridgeclient

import expo.modules.humanbridgeclient.protocol.Hex
import expo.modules.humanbridgeclient.protocol.InvalidQr
import expo.modules.humanbridgeclient.protocol.QrParser
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Strict-validation tests for the QR payload parser. `exp` is injected so these
 * tests never depend on wall-clock time.
 */
class QrParserTest {

  private val now = 1_700_000_000L

  private fun validQr(
    ip: String = "192.168.100.6",
    port: Int = 51234,
    exp: Long = now + 90,
    sid: String = "a".repeat(32),
    cred: String = "b".repeat(64),
    pc: String = "c".repeat(64),
    tls: String = "d".repeat(64),
    host: String = "DESKTOP-ABC123",
  ): String = """{"v":1,"ip":"$ip","port":$port,"sid":"$sid","cred":"$cred","pc":"$pc","tls":"$tls","exp":$exp,"host":"$host"}"""

  @Test
  fun `accepts a well-formed private-network payload`() {
    val qr = QrParser.parse(validQr(), nowEpochSec = now)
    assertEquals(1, qr.version)
    assertEquals(51234, qr.port)
    assertEquals(16, qr.sessionId.size)
    assertEquals(32, qr.credential.size)
    assertEquals(32, qr.pcFingerprint.size)
    assertEquals(32, qr.tlsFingerprint.size)
    assertEquals("DESKTOP-ABC123", qr.host)
    assertEquals(now + 90, qr.expiresAtEpochSec)
  }

  @Test
  fun `accepts all RFC1918 ranges`() {
    for (ip in listOf("10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.1")) {
      assertNotNull(QrParser.parse(validQr(ip = ip), nowEpochSec = now))
    }
  }

  @Test
  fun `rejects public and loopback ips by default`() {
    for (ip in listOf("8.8.8.8", "127.0.0.1", "169.254.1.1", "0.0.0.0")) {
      try {
        QrParser.parse(validQr(ip = ip), nowEpochSec = now)
        fail("expected rejection for $ip")
      } catch (e: InvalidQr) { /* expected */ }
    }
  }

  @Test
  fun `loopback allowed only in dev-harness mode`() {
    assertNotNull(QrParser.parse(validQr(ip = "127.0.0.1"), nowEpochSec = now, allowLoopback = true))
  }

  @Test
  fun `rejects wrong protocol version`() {
    val qr = """{"v":2,"ip":"192.168.1.1","port":1,"sid":"${"a".repeat(32)}","cred":"${"b".repeat(64)}","pc":"${"c".repeat(64)}","tls":"${"d".repeat(64)}","exp":${now + 90},"host":"h"}"""
    try {
      QrParser.parse(qr, nowEpochSec = now)
      fail("expected version rejection")
    } catch (e: InvalidQr) { /* expected */ }
  }

  @Test
  fun `rejects expired qr`() {
    try {
      QrParser.parse(validQr(exp = now), nowEpochSec = now)
      fail("expected expiry rejection")
    } catch (e: InvalidQr) { /* expected */ }
    // Exactly-expired (exp == now) is rejected; exp == now+1 is accepted.
    assertNotNull(QrParser.parse(validQr(exp = now + 1), nowEpochSec = now))
  }

  @Test
  fun `rejects uppercase and non-hex secret fields`() {
    try {
      QrParser.parse(validQr(sid = "A".repeat(32)), nowEpochSec = now)
      fail("expected uppercase sid rejection")
    } catch (e: InvalidQr) { /* expected */ }
    try {
      QrParser.parse(validQr(cred = "z".repeat(64)), nowEpochSec = now)
      fail("expected non-hex cred rejection")
    } catch (e: InvalidQr) { /* expected */ }
    // Short/long are rejected too.
    try {
      QrParser.parse(validQr(pc = "c".repeat(63)), nowEpochSec = now)
      fail("expected short pc rejection")
    } catch (e: InvalidQr) { /* expected */ }
  }

  @Test
  fun `rejects missing fields, bad port, and non-json`() {
    try { QrParser.parse(validQr(port = 0), nowEpochSec = now); fail() } catch (e: InvalidQr) {}
    try { QrParser.parse(validQr(port = 70000), nowEpochSec = now); fail() } catch (e: InvalidQr) {}
    try { QrParser.parse("{not json", nowEpochSec = now); fail() } catch (e: InvalidQr) {}
    val missing = """{"v":1,"ip":"192.168.1.1","port":1,"sid":"${"a".repeat(32)}","cred":"${"b".repeat(64)}","pc":"${"c".repeat(64)}","tls":"${"d".repeat(64)}","exp":${now + 90}}"""
    try { QrParser.parse(missing, nowEpochSec = now); fail("expected missing-host rejection") } catch (e: InvalidQr) {}
  }

  @Test
  fun `hex round-trips and strict decode rejects bad input`() {
    val bytes = byteArrayOf(0x00, 0x0f, 0x7f, 0x80.toByte(), 0xff.toByte())
    val hex = Hex.encode(bytes)
    assertEquals("000f7f80ff", hex)
    assertArrayEquals(bytes, Hex.decodeStrict(hex))
    assertNull(Hex.decodeStrict("0x000f"))
    assertNull(Hex.decodeStrict("ABCDEF")) // uppercase
    assertNull(Hex.decodeStrict("abc")) // odd length
    assertNull(Hex.decodeStrict("000f7f80ff", expectedBytes = 4)) // wrong length
  }
}
