package expo.modules.humanbridgeclient.session

import expo.modules.humanbridgeclient.protocol.ErrorCode
import expo.modules.humanbridgeclient.protocol.Frame
import expo.modules.humanbridgeclient.protocol.Frame.SessionParams
import expo.modules.humanbridgeclient.protocol.FrameType
import expo.modules.humanbridgeclient.protocol.Limits
import expo.modules.humanbridgeclient.protocol.ProtocolException
import expo.modules.humanbridgeclient.protocol.SessionMessages
import expo.modules.humanbridgeclient.protocol.Frame.MAX_BODY
import expo.modules.humanbridgeclient.protocol.WireFrame
import expo.modules.humanbridgeclient.storage.ReceivedFileStorage
import expo.modules.humanbridgeclient.util.TextRateLimiter
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.locks.ReentrantLock
import javax.net.ssl.SSLSocket
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

/**
 * Established, pinned TLS session with the PC: bidirectional text, bidirectional file
 * transfers, idle / max-duration / stall timers, and protocol error handling.
 *
 * Threading model (plain threads, no coroutines):
 *  - One reader thread runs [readLoop], blocking on the socket and dispatching frames.
 *  - ALL writes go through a single [ReentrantLock] ([sendLock]) guarded writer, so no two
 *    threads ever write to the socket concurrently. [sendText]/[sendFrame] block until the
 *    frame is written (Delivered == written to socket).
 *  - One timer thread enforces idle / max-session / stall.
 *
 * Security invariants are inherited from the pinned TLS socket and are not altered here.
 * No message contents, keys or credentials are logged.
 */
class BridgeSession(
  private val socket: Socket,
  private val ssl: SSLSocket,
  private val input: InputStream,
  private val output: OutputStream,
  val params: SessionParams,
  private val isPc: Boolean,
  val remoteName: String,
  val remoteAddress: String,
  storage: ReceivedFileStorage,
  private val onClosed: (reason: String, transient: Boolean) -> Unit,
) {
  interface Listener {
    /** Connection dropped/ended by the PC — distinct from a pairing failure. */
    fun onDisconnected(reason: String, transient: Boolean)
    fun onText(text: String, timestamp: Long)
    fun onTransfer(snapshot: TransferSnapshot)
    fun onOffer(offer: FileOfferInfo)
    fun onTransferComplete(snapshot: TransferSnapshot, result: TransferResult)
    fun onIdleWarning(seconds: Int)
  }

  var listener: Listener? = null

  private val sendLock = ReentrantLock()
  private val inboundText = TextRateLimiter()
  private val outboundText = TextRateLimiter()
  private val nextTextId = AtomicLong(1)
  private val closed = AtomicBoolean(false)
  private val connectedAt = System.currentTimeMillis()
  @Volatile private var lastActivity = System.currentTimeMillis()
  @Volatile private var idleWarned = false
  @Volatile private var extended = false

  val transfers = TransferManager(
    { frame -> sendFrame(frame) },
    params,
    storage,
    isPc,
    remoteName,
  )

  init {
    transfers.listener = object : TransferManager.Listener {
      override fun onUpdate(snapshot: TransferSnapshot) {
        runCatching { listener?.onTransfer(snapshot) }
      }

      override fun onOffer(offer: FileOfferInfo) {
        runCatching { listener?.onOffer(offer) }
      }

      override fun onComplete(snapshot: TransferSnapshot, result: TransferResult) {
        runCatching { listener?.onTransferComplete(snapshot, result) }
      }
    }
  }

  val isClosed: Boolean get() = closed.get()

  /** Starts the reader and timer threads. */
  fun start() {
    // In-session we block indefinitely on read; the timer thread owns idle teardown so a
    // read timeout is never mistaken for a disconnect.
    runCatching { socket.soTimeout = 0 }
    thread(name = "hb-session-read", isDaemon = true) { readLoop() }
    thread(name = "hb-session-timer", isDaemon = true) { timerLoop() }
  }

  /**
   * Sends a text message. Blocking; performs the actual send on the caller thread via the
   * serialized writer. Returns once the frame is written (Delivered = written to socket).
   */
  fun sendText(text: String) {
    val byteCount = text.toByteArray(Charsets.UTF_8).size
    if (byteCount == 0) throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Empty text.")
    if (byteCount > params.maxTextBytes) throw ProtocolException(ErrorCode.MESSAGE_TOO_LARGE, "Text is too large.")
    if (!outboundText.tryAcquire()) {
      throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Text rate limit exceeded (120 per 10 seconds).")
    }
    val id = nextTextId.incrementAndGet() and 0xFFFFFFFFL
    writeNow(WireFrame(FrameType.TEXT, SessionMessages.text(id, text, params.maxTextBytes.toInt())))
  }

  /** Blocking. Sends a file; returns the final result after receiver acknowledgement. */
  fun sendFile(name: String, size: Long, open: () -> java.io.InputStream): TransferResult =
    transfers.sendFile(name, size, open)

  fun acceptIncoming(id: Long): Boolean = transfers.acceptIncoming(id)

  fun rejectIncoming(id: Long, code: Int = ErrorCode.PROTOCOL_VIOLATION) {
    transfers.rejectIncoming(id, code)
  }

  fun cancelTransfer(id: Long, reason: String) {
    transfers.cancelTransfer(id, reason)
  }

  /** Ends the session cleanly with a BYE. Safe from any thread. */
  fun close(reason: String) {
    thread(name = "hb-session-close", isDaemon = true) { terminate(reason, transient = false, sendBye = true) }
  }

  /** Tears down without sending BYE. Idempotent. */
  fun dispose() {
    terminate("session disposed", transient = false, sendBye = false)
  }

  // ---- send path: a single serialized writer owns the socket (sendLock) ----

  /** Blocking write of one frame; serialized by [sendLock] so writes never interleave. */
  private fun sendFrame(frame: WireFrame) {
    if (closed.get()) throw IOException("session closed")
    writeNow(frame)
  }

  /** Blocking write used by [sendText] (and internally) — serialized by [sendLock]. */
  private fun writeNow(frame: WireFrame) {
    sendLock.withLock { writeFully(encode(frame)) }
  }

  private fun writeFully(bytes: ByteArray) {
    // OutputStream.write(byte[]) writes the whole buffer or throws; the TLS stream does not
    // do short writes. Flush so the peer receives the frame promptly.
    output.write(bytes)
    output.flush()
  }

  private fun encode(frame: WireFrame): ByteArray {
    val bodyLength = frame.payload.size + 1
    if (bodyLength > MAX_BODY) throw ProtocolException(ErrorCode.MESSAGE_TOO_LARGE, "Frame exceeds limit.")
    val out = ByteArray(5 + frame.payload.size)
    out[0] = ((bodyLength ushr 24) and 0xFF).toByte()
    out[1] = ((bodyLength ushr 16) and 0xFF).toByte()
    out[2] = ((bodyLength ushr 8) and 0xFF).toByte()
    out[3] = (bodyLength and 0xFF).toByte()
    out[4] = frame.type.toByte()
    System.arraycopy(frame.payload, 0, out, 5, frame.payload.size)
    return out
  }

  // ---- read path ----

  private fun readLoop() {
    try {
      while (!closed.get()) {
        val frame = readFrame(input) ?: run {
          terminate("connection closed", transient = true, sendBye = false)
          return
        }
        lastActivity = System.currentTimeMillis()

        when (frame.type) {
          FrameType.TEXT -> {
            if (!inboundText.tryAcquire()) {
              terminate("text rate limit exceeded", transient = false, sendBye = false)
              return
            }
            val message = SessionMessages.parseText(frame.payload, params.maxTextBytes.toInt())
            runCatching { listener?.onText(message.text, System.currentTimeMillis()) }
          }
          FrameType.FILE_OFFER,
          FrameType.FILE_ACCEPT,
          FrameType.FILE_REJECT,
          FrameType.FILE_DATA,
          FrameType.FILE_ACK,
          FrameType.FILE_COMPLETE,
          FrameType.FILE_RESULT,
          FrameType.CANCEL,
          -> transfers.handleFrame(frame)

          FrameType.EXTEND -> Unit
          FrameType.PING -> sendFrame(WireFrame.empty(FrameType.PONG))
          FrameType.PONG -> Unit
          FrameType.BYE -> {
            val reason = SessionMessages.parseBye(frame.payload)
            listener?.onDisconnected("PC ended session: $reason", false)
            terminate("PC ended session: $reason", transient = false, sendBye = false)
            return
          }
          FrameType.ERROR -> {
            val (code, message) = SessionMessages.parseError(frame.payload)
            listener?.onDisconnected("PC error ${code.toString(16)}: $message", false)
            terminate("PC error: $message", transient = false, sendBye = false)
            return
          }
          else -> throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Unexpected frame type.")
        }
      }
    } catch (e: SocketTimeoutException) {
      // soTimeout is 0 (infinite) in-session, so this is unexpected; treat as a network
      // loss rather than a clean close. The timer thread owns idle teardown.
      listener?.onDisconnected("connection timed out", true)
      terminate("connection timed out", transient = true, sendBye = false)
    } catch (e: ProtocolException) {
      listener?.onDisconnected("protocol error: ${e.message}", false)
      terminate("protocol error: ${e.message}", transient = false, sendBye = false)
    } catch (e: IOException) {
      listener?.onDisconnected("network connection lost", true)
      terminate("network connection lost", transient = true, sendBye = false)
    } catch (e: Exception) {
      listener?.onDisconnected(e.message ?: "session failed", true)
      terminate(e.message ?: "session failed", transient = true, sendBye = false)
    }
  }

  /**
   * Reads one full frame handling partial reads. Returns null on clean EOF before any
   * header byte. Throws [ProtocolException] on truncation or oversized length.
   */
  private fun readFrame(input: InputStream): WireFrame? {
    val header = ByteArray(5)
    val first = readUpTo(input, header, allowEof = true)
    if (first == 0) return null
    if (first != 5) throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Truncated frame header.")

    val bodyLength = ByteBuffer.wrap(header, 0, 4).int and 0xFFFFFFFFL.toInt()
    if (bodyLength < 1 || bodyLength > MAX_BODY) {
      throw ProtocolException(ErrorCode.MESSAGE_TOO_LARGE, "Frame length invalid.")
    }
    val payloadLen = bodyLength - 1
    val payload = if (payloadLen > 0) ByteArray(payloadLen) else ByteArray(0)
    if (payloadLen > 0) {
      val got = readUpTo(input, payload, allowEof = false)
      if (got != payload.size) throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Truncated frame body.")
    }
    return WireFrame(header[4].toInt() and 0xFF, payload)
  }

  private fun readUpTo(input: InputStream, buffer: ByteArray, allowEof: Boolean): Int {
    var total = 0
    while (total < buffer.size) {
      val n = input.read(buffer, total, buffer.size - total)
      if (n < 0) {
        if (total == 0 && allowEof) return 0
        throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Truncated frame.")
      }
      if (n == 0) {
        if (total == 0 && allowEof) return 0
        throw IOException("read returned 0")
      }
      total += n
    }
    return total
  }

  private fun timerLoop() {
    try {
      while (!closed.get()) {
        Thread.sleep(1000)
        val now = System.currentTimeMillis()

        if (now - connectedAt >= Limits.MAX_SESSION_MINUTES * 60_000L) {
          terminate("maximum session duration reached", transient = false, sendBye = true)
          return
        }

        val idle = now - lastActivity
        val idleTimeout = params.idleTimeoutSec * 1000L
        if (idle >= idleTimeout) {
          terminate("idle timeout", transient = false, sendBye = true)
          return
        }

        if (idle < idleTimeout - (Limits.IDLE_WARN_SECONDS + 10) * 1000L) {
          idleWarned = false
          extended = false
        }

        if (idle >= idleTimeout - Limits.IDLE_WARN_SECONDS * 1000L && !idleWarned) {
          idleWarned = true
          runCatching { listener?.onIdleWarning(Limits.IDLE_WARN_SECONDS) }
        }

        // The PC sends EXTEND when it has active transfers; the device may ignore it.
        transfers.checkStall(now)
      }
    } catch (_: InterruptedException) {
    }
  }

  private fun terminate(reason: String, transient: Boolean, sendBye: Boolean) {
    if (!closed.compareAndSet(false, true)) return
    if (sendBye) {
      runCatching { sendLock.withLock { writeFully(encode(WireFrame(FrameType.BYE, SessionMessages.bye(reason)))) } }
    }
    runCatching { transfers.dispose() }
    runCatching { ssl.close() }
    runCatching { socket.close() }
    runCatching { input.close() }
    runCatching { output.close() }
    runCatching { listener?.onDisconnected(reason, transient) }
    runCatching { onClosed(reason, transient) }
  }
}