package expo.modules.humanbridgeclient.network

import expo.modules.humanbridgeclient.pairing.FrameTransport
import expo.modules.humanbridgeclient.pairing.Transport
import expo.modules.humanbridgeclient.protocol.QrPayload
import expo.modules.humanbridgeclient.tls.TlsConnector
import java.io.IOException
import javax.net.ssl.SSLSocket

/**
 * Opens the outbound-only TLS connection to the PC listener.
 *
 * This is the single network egress path: it dials `qr.ip:qr.port` as a TCP
 * client, wraps it in TLS pinned to the QR `tls` fingerprint, and hands back a
 * frame transport. It never binds, listens, or accepts a connection — the PC is
 * always the listener, the device is always the client.
 */
object BridgeConnection {

  /** Connect timeout and the socket read timeout used while awaiting frames. */
  const val CONNECT_TIMEOUT_MS = 10_000
  const val READ_TIMEOUT_MS = 45_000

  fun connect(qr: QrPayload): Pair<SSLSocket, Transport> {
    val factory = TlsConnector.factoryFor(qr.tlsFingerprint)
    val socket = try {
      TlsConnector.connect(factory, qr.ip, qr.port, CONNECT_TIMEOUT_MS)
    } catch (e: IOException) {
      throw e
    }
    socket.soTimeout = READ_TIMEOUT_MS
    val transport = FrameTransport(socket.inputStream, socket.outputStream)
    return Pair(socket, transport)
  }
}
