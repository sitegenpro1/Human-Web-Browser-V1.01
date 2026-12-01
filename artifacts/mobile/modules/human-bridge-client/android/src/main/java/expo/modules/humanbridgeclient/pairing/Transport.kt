package expo.modules.humanbridgeclient.pairing

import java.io.EOFException
import java.io.IOException

/**
 * Transport abstraction over the TLS connection, so the pairing state machine
 * can be exercised in unit tests without real sockets.
 */
interface Transport : AutoCloseable {
  /** Sends one full frame (header + payload). */
  fun send(frame: ByteArray)

  /**
   * Reads exactly one full frame from the wire, blocking up to the socket's read
   * timeout. Returns the frame type and payload.
   *
   * @throws IOException on timeout or connection failure.
   * @throws EOFException on clean end-of-stream.
   */
  fun receive(): Pair<Int, ByteArray>
}

/**
 * FrameTransport reads/writes the `[u32 body][u8 type][payload]` envelope over a
 * bidirectional byte stream.
 */
class FrameTransport(
  private val input: java.io.InputStream,
  private val output: java.io.OutputStream,
) : Transport {

  override fun send(frame: ByteArray) {
    output.write(frame)
    output.flush()
  }

  override fun receive(): Pair<Int, ByteArray> {
    val header = readFully(5)
    val (type, totalLen) = expo.modules.humanbridgeclient.protocol.Frame.decodeHeader(header)
    val payloadLen = totalLen - 5
    val payload = if (payloadLen > 0) readFully(payloadLen) else ByteArray(0)
    return Pair(type, payload)
  }

  private fun readFully(n: Int): ByteArray {
    val buf = ByteArray(n)
    var off = 0
    while (off < n) {
      val read = input.read(buf, off, n - off)
      if (read < 0) throw EOFException("connection closed mid-frame")
      off += read
    }
    return buf
  }

  override fun close() {
    runCatching { input.close() }
    runCatching { output.close() }
  }
}
