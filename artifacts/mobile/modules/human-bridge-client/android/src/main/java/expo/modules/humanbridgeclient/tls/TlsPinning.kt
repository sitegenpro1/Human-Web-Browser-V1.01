package expo.modules.humanbridgeclient.tls

import expo.modules.humanbridgeclient.crypto.BridgeCrypto
import java.net.InetAddress
import java.net.Socket
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

/**
 * Pins the PC's self-signed TLS certificate by SHA-256 over its DER bytes,
 * compared against the `tls` fingerprint from the QR payload.
 *
 * There is no CA trust and no chain validation: the ONLY thing that makes the
 * connection trustworthy is an exact fingerprint match. Anything else — expired
 * cert, unknown issuer, wrong key, a look-alike certificate — is rejected. The
 * default JVM trust stores are bypassed entirely because we install this as the
 * sole trust manager on the socket's SSLContext.
 *
 * Fail-closed: an empty chain, a mismatch, or any error throws and the handshake
 * is aborted. No fallback path exists.
 */
class Sha256PinTrustManager(private val pinnedFingerprint: ByteArray) : X509TrustManager {

  init {
    require(pinnedFingerprint.size == 32) { "pinned fingerprint must be 32 bytes" }
  }

  override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
    // We are the client; the server does not request a client certificate.
    throw CertificateException("client certificates are not used")
  }

  override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
    // No CA trust: the leaf certificate's SHA-256(DER) must equal the QR `tls` pin.
    if (chain.isEmpty()) throw CertificateException("empty certificate chain")
    val der = chain[0].encoded
    val actual = BridgeCrypto.sha256(der)
    if (!BridgeCrypto.fixedTimeEquals(actual, pinnedFingerprint)) {
      // Never include the actual fingerprint in the message: it is secret-adjacent.
      throw CertificateException("TLS certificate fingerprint does not match pin")
    }
  }

  override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
}

/**
 * Builds an [SSLSocketFactory] that enforces both the fingerprint pin and the
 * protocol floor. Only TLS 1.2 and 1.3 are enabled; SSLv3/TLSv1/TLSv1.1 are
 * removed so a downgrade cannot be negotiated.
 */
object TlsConnector {

  private val ENABLED_PROTOCOLS = arrayOf("TLSv1.2", "TLSv1.3")

  fun factoryFor(pinnedFingerprint: ByteArray): SSLSocketFactory {
    val tm = Sha256PinTrustManager(pinnedFingerprint)
    // A null trust store with our explicit trust manager means "trust nothing
    // except what this manager approves" — the pin.
    val context = SSLContext.getInstance("TLS")
    context.init(null, arrayOf<X509TrustManager>(tm), null)
    return context.socketFactory
  }

  /**
   * Connects an TLS socket to [host]:[port] through [factory], restricts the
   * enabled protocols to TLS 1.2/1.3, and initiates the handshake. The caller is
   * responsible for timeouts on the underlying socket.
   *
   * This performs an outbound connection only; nothing here ever listens or binds.
   */
  fun connect(factory: SSLSocketFactory, host: String, port: Int, connectTimeoutMs: Int): SSLSocket {
    val socket = factory.createSocket() as SSLSocket
    try {
      socket.enabledProtocols = ENABLED_PROTOCOLS.intersect(socket.supportedProtocols.toSet()).toTypedArray()
      if (socket.enabledProtocols.isEmpty()) {
        socket.close()
        throw IllegalStateException("no supported TLS 1.2/1.3 protocol available")
      }
      socket.tcpNoDelay = true
      socket.connect(InetAddress.getByName(host).let { java.net.InetSocketAddress(it, port) }, connectTimeoutMs)
      socket.startHandshake()
      return socket
    } catch (e: Throwable) {
      runCatching { socket.close() }
      throw e
    }
  }
}
