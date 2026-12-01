package expo.modules.humanbridgeclient.protocol

import org.json.JSONObject
import java.net.Inet4Address
import java.net.InetAddress

/**
 * Parsed and strictly-validated QR payload (`QrPayload.ToJson()` on Windows).
 *
 * The QR is camelCase JSON with exactly these fields: `v, ip, port, sid, cred,
 * pc, tls, exp, host`. Validation is fail-closed: any deviation (wrong version,
 * wrong hex length/case, non-private IP, expired `exp`) throws [InvalidQr].
 *
 * `sid`/`cred` are single-use and never persisted or logged. Only the PC
 * hostname is surfaced to the UI.
 */
data class QrPayload(
  val version: Int,
  val ip: String,
  val port: Int,
  val sessionId: ByteArray,      // 16 bytes from `sid`
  val credential: ByteArray,     // 32 bytes from `cred`
  val pcFingerprint: ByteArray,  // 32 bytes from `pc` (long-term PC identity)
  val tlsFingerprint: ByteArray, // 32 bytes from `tls` (TLS cert DER pin)
  val expiresAtEpochSec: Long,   // `exp`
  val host: String,
)

class InvalidQr(message: String) : Exception(message)

object QrParser {
  const val PROTOCOL_VERSION = 1
  const val SESSION_ID_BYTES = 16
  const val CREDENTIAL_BYTES = 32
  const val FINGERPRINT_BYTES = 32

  private val REQUIRED_FIELDS = setOf("v", "ip", "port", "sid", "cred", "pc", "tls", "exp", "host")

  /**
   * Parses and validates a scanned QR string.
   *
   * @param nowEpochSec current Unix seconds, injected for testability.
   * @param allowLoopback permits 127.0.0.0/8 (dev-harness only); production
   *   scanning passes false so only RFC1918 private addresses are accepted,
   *   matching the Windows listener's own bind policy.
   */
  fun parse(qr: String, nowEpochSec: Long = System.currentTimeMillis() / 1000, allowLoopback: Boolean = false): QrPayload {
    val obj = try {
      JSONObject(qr)
    } catch (e: Exception) {
      throw InvalidQr("QR is not a valid JSON object")
    }

    // Reject missing required fields explicitly so the error is precise.
    for (field in REQUIRED_FIELDS) {
      if (!obj.has(field)) throw InvalidQr("QR missing field: $field")
    }

    val version = obj.optInt("v", Int.MIN_VALUE)
    if (version != PROTOCOL_VERSION) throw InvalidQr("Unsupported protocol version")

    val ip = obj.optString("ip", "")
    validateIp(ip, allowLoopback)

    // `port` is OS-assigned ephemeral; must be a valid TCP port.
    val port = obj.optInt("port", -1)
    if (port < 1 || port > 65535) throw InvalidQr("Invalid port")

    val sidHex = obj.optString("sid", "")
    val sessionId = Hex.decodeStrict(sidHex, SESSION_ID_BYTES)
      ?: throw InvalidQr("Invalid sid (expected ${SESSION_ID_BYTES * 2} lowercase hex chars)")

    val credHex = obj.optString("cred", "")
    val credential = Hex.decodeStrict(credHex, CREDENTIAL_BYTES)
      ?: throw InvalidQr("Invalid cred (expected ${CREDENTIAL_BYTES * 2} lowercase hex chars)")

    val pcHex = obj.optString("pc", "")
    val pcFingerprint = Hex.decodeStrict(pcHex, FINGERPRINT_BYTES)
      ?: throw InvalidQr("Invalid pc (expected ${FINGERPRINT_BYTES * 2} lowercase hex chars)")

    val tlsHex = obj.optString("tls", "")
    val tlsFingerprint = Hex.decodeStrict(tlsHex, FINGERPRINT_BYTES)
      ?: throw InvalidQr("Invalid tls (expected ${FINGERPRINT_BYTES * 2} lowercase hex chars)")

    // `exp` is Unix seconds (UTC). Reject if already expired.
    if (!obj.opt("exp").let { it is Number }) throw InvalidQr("Invalid exp")
    val exp = obj.getLong("exp")
    if (exp <= nowEpochSec) throw InvalidQr("QR expired")

    val host = obj.optString("host", "").trim()
    if (host.isEmpty()) throw InvalidQr("Invalid host")

    return QrPayload(
      version = version,
      ip = ip,
      port = port,
      sessionId = sessionId,
      credential = credential,
      pcFingerprint = pcFingerprint,
      tlsFingerprint = tlsFingerprint,
      expiresAtEpochSec = exp,
      host = host,
    )
  }

  /**
   * Enforces the private-network invariant. The PC only ever binds a single
   * RFC1918 private IPv4 address (10/8, 172.16/12, 192.168/16); loopback is
   * allowed only when [allowLoopback] is set for the dev harness.
   */
  private fun validateIp(ip: String, allowLoopback: Boolean) {
    val addr = try {
      // getByName on a literal IPv4 string does not perform a DNS lookup.
      InetAddress.getByName(ip)
    } catch (e: Exception) {
      throw InvalidQr("Invalid ip")
    }
    if (addr !is Inet4Address) throw InvalidQr("ip is not IPv4")
    if (!addr.isSiteLocalAddress && !isRfc1918(addr) && !(allowLoopback && addr.isLoopbackAddress)) {
      throw InvalidQr("ip is not a private address")
    }
  }

  private fun isRfc1918(addr: Inet4Address): Boolean {
    val b = addr.address
    return when {
      b[0].toInt() and 0xFF == 10 -> true
      b[0].toInt() and 0xFF == 172 && (b[1].toInt() and 0xFF) in 16..31 -> true
      b[0].toInt() and 0xFF == 192 && b[1].toInt() and 0xFF == 168 -> true
      else -> false
    }
  }
}
