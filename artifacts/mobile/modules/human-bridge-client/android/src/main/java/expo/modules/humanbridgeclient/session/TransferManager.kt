package expo.modules.humanbridgeclient.session

import expo.modules.humanbridgeclient.protocol.ErrorCode
import expo.modules.humanbridgeclient.protocol.WireFrame
import expo.modules.humanbridgeclient.protocol.Frame.SessionParams
import expo.modules.humanbridgeclient.protocol.FrameType
import expo.modules.humanbridgeclient.protocol.Limits
import expo.modules.humanbridgeclient.protocol.ProtocolException
import expo.modules.humanbridgeclient.protocol.SessionMessages
import expo.modules.humanbridgeclient.storage.ReceivedFileSink
import expo.modules.humanbridgeclient.storage.ReceivedFileStorage
import expo.modules.humanbridgeclient.storage.SavedFile
import expo.modules.humanbridgeclient.util.FileNameSanitizer
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

enum class TransferDirection { INCOMING, OUTGOING }

enum class TransferStatus { OFFERED, ACTIVE, COMPLETED, FAILED, REJECTED, CANCELLED }

data class TransferSnapshot(
  val id: Long,
  val name: String,
  val size: Long,
  val transferred: Long,
  val direction: TransferDirection,
  val status: TransferStatus,
  val error: String?,
  val updatedAt: Long,
) {
  val progress: Double
    get() = if (size <= 0) {
      if (status == TransferStatus.COMPLETED) 1.0 else 0.0
    } else {
      (transferred.toDouble() / size).coerceIn(0.0, 1.0)
    }
}

data class FileOfferInfo(
  val id: Long,
  val name: String,
  val size: Long,
  val sha256Hex: String,
  val remoteName: String,
)

data class TransferResult(
  val ok: Boolean,
  val code: Int,
  val message: String,
  val finalPath: String?,
  val bytes: Long,
  /** Populated only for a successfully received file that was published to Downloads. */
  val saved: SavedFile? = null,
) {
  companion object {
    fun success(path: String?, bytes: Long) = TransferResult(true, 0, "complete", path, bytes)
    fun saved(file: SavedFile) = TransferResult(true, 0, "complete", file.contentUri, file.size, file)
    fun fail(code: Int, message: String) = TransferResult(false, code, message, null, 0)
    fun cancelled() = TransferResult(false, ErrorCode.PROTOCOL_VIOLATION, "cancelled", null, 0)
  }
}

/**
 * Bidirectional transfer engine mirroring the PC implementation: FILE_DATA chunks up to
 * the negotiated window, ACKs every 4 MiB, SHA-256 verification, and atomic publication
 * into the public Downloads folder. Blocking implementation running on caller-provided
 * worker threads (no coroutines).
 *
 * Received files are written to a per-transfer sink so two concurrent offers of the same
 * filename can never share a destination, and nothing is visible to other apps until the
 * digest matches and the sink is finalized.
 *
 * Thread-safety: all shared state is guarded by [lock]. [send] must be safe to call from
 * any thread (the session serializes writes internally).
 */
class TransferManager(
  private val send: (WireFrame) -> Unit,
  private val params: SessionParams,
  private val storage: ReceivedFileStorage,
  private val isPc: Boolean,
  private val remoteName: String,
) {
  interface Listener {
    fun onUpdate(snapshot: TransferSnapshot)
    fun onOffer(offer: FileOfferInfo)
    fun onComplete(snapshot: TransferSnapshot, result: TransferResult)
  }

  var listener: Listener? = null

  private class OutgoingTx(
    val id: Long,
    val name: String,
    val size: Long,
    val sha: ByteArray,
    val open: () -> InputStream,
  ) {
    val decision = CompletableFuture<Boolean>()
    val completion = CompletableFuture<TransferResult>()
    val ackSignal = Semaphore(0)
    @Volatile var sent = 0L
    var acked = 0L
    var lastProgress = System.currentTimeMillis()
    var status = TransferStatus.OFFERED
    var error: String? = null
    var rejectCode = ErrorCode.BUSY
    @Volatile var cancelled = false
  }

  private class IncomingTx(
    val id: Long,
    val name: String,
    val size: Long,
    val sha: ByteArray,
    val sink: ReceivedFileSink,
  ) {
    val digest: MessageDigest = MessageDigest.getInstance("SHA-256")
    var received = 0L
    var lastAck = 0L
    var nextIndex = 0L
    var status = TransferStatus.OFFERED
    var error: String? = null
    var lastProgress = System.currentTimeMillis()
    val offeredAt = System.currentTimeMillis()
  }

  private val lock = Any()
  private val outgoing = HashMap<Long, OutgoingTx>()
  private val incoming = HashMap<Long, IncomingTx>()
  private var undecided = 0
  private var nextOutgoing: Long = if (isPc) Limits.PC_TRANSFER_ID_BASE else 1L

  fun snapshot(): List<TransferSnapshot> = synchronized(lock) {
    outgoing.values.map(::makeSnapshot) + incoming.values.map(::makeSnapshot)
  }

  val hasActiveTransfers: Boolean
    get() = synchronized(lock) {
      outgoing.values.any { it.status == TransferStatus.ACTIVE } ||
        incoming.values.any { it.status == TransferStatus.ACTIVE }
    }

  /** Blocking. Sends a file, streaming chunks subject to the window; returns the final result. */
  fun sendFile(name: String, size: Long, open: () -> InputStream): TransferResult {
    if (size < 0) {
      throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Invalid file size.")
    }
    if (size > params.maxFileBytes) {
      throw ProtocolException(ErrorCode.SIZE_EXCEEDED, "File exceeds the maximum file size.")
    }
    val sanitized = FileNameSanitizer.sanitize(name)
    val sha = open().use { input -> digest(input) }

    val tx = OutgoingTx(acquireOutgoingId(), sanitized, size, sha, open)
    synchronized(lock) { outgoing[tx.id] = tx }
    raiseUpdate(tx)

    var result = TransferResult.cancelled()
    try {
      send(WireFrame(FrameType.FILE_OFFER, SessionMessages.fileOffer(tx.id, tx.name, tx.size, tx.sha)))

      val accepted = try {
        tx.decision.get(90, TimeUnit.SECONDS)
      } catch (e: java.util.concurrent.TimeoutException) {
        throw ProtocolException(ErrorCode.APPROVAL_TIMEOUT, "No response to file offer.")
      }
      if (!accepted) {
        result = TransferResult.fail(tx.rejectCode, "rejected")
        setOutgoingStatus(tx, TransferStatus.REJECTED, "rejected")
        return result
      }

      setOutgoingStatus(tx, TransferStatus.ACTIVE, null)

      open().use { input ->
        val buffer = ByteArray(params.chunkBytes.toInt())
        var index = 0L
        var sent = 0L
        while (sent < size) {
          waitForWindow(tx)
          if (tx.cancelled) throw CancellationException("cancelled")
          val want = minOf(buffer.size.toLong(), size - sent).toInt()
          val read = input.read(buffer, 0, want)
          if (read <= 0) throw IOException("File ended before the expected size.")
          send(WireFrame(FrameType.FILE_DATA, SessionMessages.fileData(tx.id, index, buffer, 0, read)))
          index++
          sent += read
          synchronized(lock) {
            tx.sent = sent
            if (sent < size) tx.lastProgress = System.currentTimeMillis()
          }
          raiseUpdate(tx)
        }
      }

      send(WireFrame(FrameType.FILE_COMPLETE, SessionMessages.u32(FrameType.FILE_COMPLETE, tx.id)))
      synchronized(lock) { tx.lastProgress = System.currentTimeMillis() }

      result = try {
        tx.completion.get(120, TimeUnit.SECONDS)
      } catch (e: java.util.concurrent.TimeoutException) {
        TransferResult.fail(ErrorCode.INTERNAL_ERROR, "Transfer result timed out.")
      }
      setOutgoingStatus(
        tx,
        if (result.ok) TransferStatus.COMPLETED else TransferStatus.FAILED,
        if (result.ok) null else result.message,
      )
      return result
    } catch (e: CancellationException) {
      result = TransferResult.cancelled()
      setOutgoingStatus(tx, TransferStatus.CANCELLED, "cancelled")
      return result
    } catch (e: ProtocolException) {
      result = TransferResult.fail(e.code, e.message ?: "failed")
      setOutgoingStatus(tx, TransferStatus.FAILED, result.message)
      return result
    } catch (e: Exception) {
      result = TransferResult.fail(ErrorCode.INTERNAL_ERROR, e.message ?: "failed")
      setOutgoingStatus(tx, TransferStatus.FAILED, result.message)
      return result
    } finally {
      synchronized(lock) { outgoing.remove(tx.id) }
      raiseComplete(tx, result)
    }
  }

  fun acceptIncoming(id: Long): Boolean {
    val tx: IncomingTx
    synchronized(lock) {
      val candidate = incoming[id] ?: return false
      if (candidate.status != TransferStatus.OFFERED) return false
      candidate.status = TransferStatus.ACTIVE
      if (undecided > 0) undecided--
      tx = candidate
    }
    return try {
      synchronized(lock) {
        tx.lastProgress = System.currentTimeMillis()
      }
      send(WireFrame(FrameType.FILE_ACCEPT, SessionMessages.u32(FrameType.FILE_ACCEPT, id)))
      raiseUpdate(tx)
      true
    } catch (e: Exception) {
      synchronized(lock) {
        tx.status = TransferStatus.FAILED
        tx.error = e.message
        incoming.remove(id)
      }
      runCatching { tx.sink.abort() }
      safeSend(WireFrame(FrameType.FILE_REJECT, SessionMessages.fileReject(id, ErrorCode.INTERNAL_ERROR)))
      raiseUpdate(tx)
      raiseComplete(tx, TransferResult.fail(ErrorCode.INTERNAL_ERROR, e.message ?: "failed"))
      false
    }
  }

  fun rejectIncoming(id: Long, code: Int = ErrorCode.PROTOCOL_VIOLATION) {
    val tx: IncomingTx
    synchronized(lock) {
      val candidate = incoming[id] ?: return
      if (candidate.status != TransferStatus.OFFERED) return
      candidate.status = TransferStatus.REJECTED
      candidate.error = "rejected"
      if (undecided > 0) undecided--
      incoming.remove(id)
      tx = candidate
    }
    // The offer-time sink holds a pending MediaStore row (or a .part file). Drop it now
    // rather than waiting for the 24h stale sweep.
    runCatching { tx.sink.abort() }
    safeSend(WireFrame(FrameType.FILE_REJECT, SessionMessages.fileReject(id, code)))
    raiseUpdate(tx)
    raiseComplete(tx, TransferResult.fail(code, "rejected"))
  }

  fun cancelTransfer(id: Long, reason: String) {
    var outgoingTx: OutgoingTx? = null
    var incomingTx: IncomingTx? = null
    synchronized(lock) {
      outgoingTx = outgoing[id]
      incomingTx = incoming[id]
      val entry = incomingTx
      if (entry != null) {
        if (entry.status == TransferStatus.OFFERED && undecided > 0) undecided--
        entry.status = TransferStatus.CANCELLED
        entry.error = reason
        incoming.remove(id)
      }
    }
    outgoingTx?.let {
      it.cancelled = true
      it.completion.complete(TransferResult.cancelled())
    }
    incomingTx?.let {
      it.sink.abort()
      raiseUpdate(it)
      raiseComplete(it, TransferResult.cancelled())
    }
    safeSend(WireFrame(FrameType.CANCEL, SessionMessages.cancel(id, reason)))
  }

  fun handleFrame(frame: WireFrame) {
    when (frame.type) {
      FrameType.FILE_OFFER -> handleOffer(frame)
      FrameType.FILE_ACCEPT -> handleAccept(frame)
      FrameType.FILE_REJECT -> handleReject(frame)
      FrameType.FILE_DATA -> handleData(frame)
      FrameType.FILE_ACK -> handleAck(frame)
      FrameType.FILE_COMPLETE -> handleComplete(frame)
      FrameType.FILE_RESULT -> handleResult(frame)
      FrameType.CANCEL -> handleCancel(frame)
    }
  }

  fun checkStall(nowMillis: Long) {
    val stalledOutgoing = ArrayList<OutgoingTx>()
    val stalledIncoming = ArrayList<IncomingTx>()
    synchronized(lock) {
      for (tx in outgoing.values) {
        if (tx.status == TransferStatus.ACTIVE && nowMillis - tx.lastProgress > Limits.STALL_SECONDS * 1000L) {
          stalledOutgoing.add(tx)
        }
      }
      for (tx in incoming.values) {
        if (tx.status == TransferStatus.ACTIVE && nowMillis - tx.lastProgress > Limits.STALL_SECONDS * 1000L) {
          stalledIncoming.add(tx)
        }
      }
    }
    for (tx in stalledOutgoing) {
      tx.cancelled = true
      safeSend(WireFrame(FrameType.CANCEL, SessionMessages.cancel(tx.id, "stalled")))
    }
    for (tx in stalledIncoming) {
      var claimed = false
      synchronized(lock) {
        if (incoming.remove(tx.id) != null) {
          claimed = true
          tx.status = TransferStatus.FAILED
          tx.error = "stalled"
        }
      }
      if (!claimed) continue
      runCatching { tx.sink.abort() }
      safeSend(WireFrame(FrameType.CANCEL, SessionMessages.cancel(tx.id, "stalled")))
      raiseUpdate(tx)
      raiseComplete(tx, TransferResult.fail(ErrorCode.INTERNAL_ERROR, "Transfer stalled."))
    }
  }

  private fun handleOffer(frame: WireFrame) {
    val offer = SessionMessages.parseFileOffer(frame.payload)
    validateIncomingId(offer.transferId)

    var rejectCode = 0
    var name = ""
    synchronized(lock) {
      if (outgoing.containsKey(offer.transferId) || incoming.containsKey(offer.transferId)) {
        throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Duplicate transfer id.")
      }
      rejectCode = when {
        offer.size > params.maxFileBytes -> ErrorCode.SIZE_EXCEEDED
        undecided >= Limits.MAX_UNDECIDED_OFFERS -> ErrorCode.BUSY
        else -> 0
      }
    }

    if (rejectCode == 0) {
      name = try {
        FileNameSanitizer.sanitize(offer.name)
      } catch (e: ProtocolException) {
        rejectCode = ErrorCode.INVALID_FILE_NAME
        ""
      }
    }

    // One sink per transfer: the destination is allocated now (so a duplicate name gets a
    // distinct name) but stays invisible until the digest is verified. Done outside the
    // transfer lock — allocating a MediaStore row can hit disk and must not stall the read
    // loop or another transfer's ACK.
    var sink: ReceivedFileSink? = null
    if (rejectCode == 0) {
      sink = try {
        storage.createSink(name)
      } catch (e: Exception) {
        rejectCode = ErrorCode.INTERNAL_ERROR
        null
      }
      if (sink == null) rejectCode = ErrorCode.INTERNAL_ERROR
    }

    var entry: IncomingTx? = null
    val created = sink
    if (rejectCode == 0 && created != null) {
      synchronized(lock) {
        // Re-check under the lock: another offer could have taken this id or filled the
        // undecided budget while the sink was being created.
        when {
          outgoing.containsKey(offer.transferId) || incoming.containsKey(offer.transferId) ->
            rejectCode = ErrorCode.PROTOCOL_VIOLATION
          undecided >= Limits.MAX_UNDECIDED_OFFERS ->
            rejectCode = ErrorCode.BUSY
          else -> {
            val tx = IncomingTx(
              id = offer.transferId,
              name = name,
              size = offer.size,
              sha = offer.sha256,
              sink = created,
            )
            incoming[tx.id] = tx
            undecided++
            entry = tx
          }
        }
      }
    }

    val accepted = entry
    if (accepted == null) {
      // Nothing will ever write into this sink: drop the pending row / .part file now.
      sink?.let { runCatching { it.abort() } }
      safeSend(WireFrame(FrameType.FILE_REJECT, SessionMessages.fileReject(offer.transferId, rejectCode)))
      return
    }
    raiseUpdate(accepted)
    listener?.onOffer(
      FileOfferInfo(accepted.id, accepted.name, accepted.size, expo.modules.humanbridgeclient.protocol.Hex.encode(accepted.sha), remoteName),
    )
  }

  private fun handleAccept(frame: WireFrame) {
    val id = SessionMessages.parseU32(frame.payload)
    val tx: OutgoingTx
    synchronized(lock) {
      tx = outgoing[id] ?: return
      tx.status = TransferStatus.ACTIVE
    }
    tx.decision.complete(true)
    raiseUpdate(tx)
  }

  private fun handleReject(frame: WireFrame) {
    val (id, code) = SessionMessages.parseFileReject(frame.payload)
    val tx = synchronized(lock) { outgoing[id] } ?: return
    tx.rejectCode = code
    tx.decision.complete(false)
  }

  private fun handleData(frame: WireFrame) {
    val (id, index, data) = SessionMessages.parseFileData(frame.payload, params.chunkBytes.toInt())
    val tx: IncomingTx
    synchronized(lock) {
      tx = incoming[id] ?: return
      if (tx.status != TransferStatus.ACTIVE) return
      if (index != tx.nextIndex) {
        throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Out-of-order file data.")
      }
      if (tx.received + data.size > tx.size) {
        throw ProtocolException(ErrorCode.SIZE_EXCEEDED, "Received more bytes than offered.")
      }
    }

    // Written and hashed in the same pass: no second read of a multi-hundred-MB file.
    try {
      tx.sink.write(data, 0, data.size)
    } catch (e: IOException) {
      // Disk full, revoked volume, or a revoked MediaStore row. Fail this transfer only —
      // the session and any other in-flight transfer stay alive.
      claimIncomingAndFail(tx, e.message ?: "could not write the file")
      return
    }
    tx.digest.update(data, 0, data.size)

    var sendAck = false
    synchronized(lock) {
      tx.received += data.size
      tx.nextIndex++
      tx.lastProgress = System.currentTimeMillis()
      sendAck = tx.received - tx.lastAck >= Limits.ACK_THRESHOLD_BYTES || tx.received == tx.size
      if (sendAck) tx.lastAck = tx.received
    }
    if (sendAck) send(WireFrame(FrameType.FILE_ACK, SessionMessages.fileAck(id, tx.received)))
    raiseUpdate(tx)
  }

  /** Removes [tx], aborts its sink and reports a failed transfer. Idempotent. */
  private fun claimIncomingAndFail(tx: IncomingTx, message: String) {
    synchronized(lock) {
      if (incoming[tx.id] !== tx) return
      incoming.remove(tx.id)
      tx.status = TransferStatus.FAILED
      tx.error = message
    }
    runCatching { tx.sink.abort() }
    safeSend(WireFrame(FrameType.CANCEL, SessionMessages.cancel(tx.id, message)))
    raiseUpdate(tx)
    raiseComplete(tx, TransferResult.fail(ErrorCode.INTERNAL_ERROR, message))
  }

  private fun handleAck(frame: WireFrame) {
    val (id, received) = SessionMessages.parseFileAck(frame.payload)
    val tx = synchronized(lock) {
      val entry = outgoing[id] ?: return
      if (received > entry.size) {
        throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "ACK exceeds file size.")
      }
      if (received > entry.acked) entry.acked = received
      entry.lastProgress = System.currentTimeMillis()
      entry
    }
    tx.ackSignal.release()
    raiseUpdate(tx)
  }

  private fun handleComplete(frame: WireFrame) {
    val id = SessionMessages.parseU32(frame.payload)
    val tx: IncomingTx
    synchronized(lock) {
      tx = incoming[id] ?: return
      if (tx.status != TransferStatus.ACTIVE) return
      if (tx.received != tx.size) {
        tx.status = TransferStatus.FAILED
        tx.error = "size mismatch"
        incoming.remove(id)
      }
    }

    if (tx.status == TransferStatus.FAILED) {
      runCatching { tx.sink.abort() }
      safeSend(WireFrame(FrameType.FILE_RESULT, SessionMessages.fileResult(id, false, ErrorCode.SIZE_EXCEEDED, "size mismatch")))
      raiseUpdate(tx)
      raiseComplete(tx, TransferResult.fail(ErrorCode.SIZE_EXCEEDED, "size mismatch"))
      return
    }

    // Digest was accumulated while streaming; only compare now.
    val actual = tx.digest.digest()
    if (!MessageDigest.isEqual(actual, tx.sha)) {
      synchronized(lock) {
        tx.status = TransferStatus.FAILED
        tx.error = "hash mismatch"
        incoming.remove(id)
      }
      runCatching { tx.sink.abort() }
      safeSend(WireFrame(FrameType.FILE_RESULT, SessionMessages.fileResult(id, false, ErrorCode.HASH_MISMATCH, "hash mismatch")))
      raiseUpdate(tx)
      raiseComplete(tx, TransferResult.fail(ErrorCode.HASH_MISMATCH, "hash mismatch"))
      return
    }

    // Verification passed. Claim the transfer BEFORE publishing: if a cancel removed it
    // from `incoming` already, it must not be finalized. Claiming first also means a
    // concurrent cancel can no longer reach the sink and delete the file we are about to
    // publish.
    synchronized(lock) {
      if (incoming[id] !== tx) return
      incoming.remove(id)
    }

    val saved = try {
      // Until this returns, no other app can see the file (MediaStore IS_PENDING on 29+,
      // hidden .part on legacy).
      tx.sink.finish()
    } catch (e: Exception) {
      synchronized(lock) {
        tx.status = TransferStatus.FAILED
        tx.error = e.message ?: "could not save"
      }
      runCatching { tx.sink.abort() }
      safeSend(WireFrame(FrameType.FILE_RESULT, SessionMessages.fileResult(id, false, ErrorCode.INTERNAL_ERROR, "could not save")))
      raiseUpdate(tx)
      raiseComplete(tx, TransferResult.fail(ErrorCode.INTERNAL_ERROR, e.message ?: "could not save"))
      return
    }

    synchronized(lock) {
      tx.status = TransferStatus.COMPLETED
      tx.received = tx.size
    }
    safeSend(WireFrame(FrameType.FILE_RESULT, SessionMessages.fileResult(id, true, 0, "complete")))
    raiseUpdate(tx)
    raiseComplete(tx, TransferResult.saved(saved))
  }

  private fun handleResult(frame: WireFrame) {
    val result = SessionMessages.parseFileResult(frame.payload)
    val tx = synchronized(lock) { outgoing[result.transferId] } ?: return
    tx.completion.complete(
      if (result.ok) {
        TransferResult.success(null, tx.size)
      } else {
        TransferResult.fail(result.code, result.message)
      },
    )
  }

  private fun handleCancel(frame: WireFrame) {
    val (id, reason) = SessionMessages.parseCancel(frame.payload)
    var outgoingTx: OutgoingTx? = null
    var incomingTx: IncomingTx? = null
    synchronized(lock) {
      outgoingTx = outgoing[id]
      val entry = incoming[id]
      if (entry != null) {
        if (entry.status == TransferStatus.OFFERED && undecided > 0) undecided--
        entry.status = TransferStatus.CANCELLED
        entry.error = reason
        incoming.remove(id)
        incomingTx = entry
      }
    }
    outgoingTx?.let {
      it.cancelled = true
      it.completion.complete(TransferResult.cancelled())
    }
    incomingTx?.let {
      it.sink.abort()
      raiseUpdate(it)
      raiseComplete(it, TransferResult.cancelled())
    }
  }

  private fun waitForWindow(tx: OutgoingTx) {
    while (true) {
      val sent: Long
      val acked: Long
      synchronized(lock) { sent = tx.sent; acked = tx.acked }
      if (sent - acked < params.windowBytes || sent == 0L) return
      if (tx.cancelled) throw CancellationException("cancelled")
      tx.ackSignal.tryAcquire(500, TimeUnit.MILLISECONDS)
    }
  }

  private fun acquireOutgoingId(): Long = synchronized(lock) {
    val limit = if (isPc) 0xFFFFFFFFL else 0x7FFFFFFFL
    for (attempt in 0 until 1024) {
      val candidate = nextOutgoing
      nextOutgoing = if (candidate == limit) {
        if (isPc) Limits.PC_TRANSFER_ID_BASE else 1L
      } else {
        candidate + 1
      }
      val inRange = if (isPc) candidate >= Limits.PC_TRANSFER_ID_BASE else candidate < Limits.PC_TRANSFER_ID_BASE
      if (inRange && !outgoing.containsKey(candidate) && !incoming.containsKey(candidate)) return candidate
    }
    throw ProtocolException(ErrorCode.BUSY, "No transfer ids available.")
  }

  private fun validateIncomingId(id: Long) {
    // The device (isPc=false) only accepts offers from the PC, which allocates ids in the
    // high range [PC_TRANSFER_ID_BASE, 0xFFFFFFFF]. Reject anything from the device range.
    if (!isPc && id < Limits.PC_TRANSFER_ID_BASE) {
      throw ProtocolException(ErrorCode.PROTOCOL_VIOLATION, "Peer transfer id outside PC range.")
    }
  }

  private fun setOutgoingStatus(tx: OutgoingTx, status: TransferStatus, error: String?) {
    synchronized(lock) {
      tx.status = status
      tx.error = error
    }
    raiseUpdate(tx)
  }

  private fun makeSnapshot(tx: OutgoingTx) = TransferSnapshot(
    tx.id, tx.name, tx.size, minOf(tx.sent, tx.size), TransferDirection.OUTGOING,
    tx.status, tx.error, System.currentTimeMillis(),
  )

  private fun makeSnapshot(tx: IncomingTx) = TransferSnapshot(
    tx.id, tx.name, tx.size, tx.received, TransferDirection.INCOMING,
    tx.status, tx.error, System.currentTimeMillis(),
  )

  private fun raiseUpdate(tx: OutgoingTx) {
    runCatching { listener?.onUpdate(makeSnapshot(tx)) }
  }

  private fun raiseUpdate(tx: IncomingTx) {
    runCatching { listener?.onUpdate(makeSnapshot(tx)) }
  }

  private fun raiseComplete(tx: OutgoingTx, result: TransferResult) {
    runCatching { listener?.onComplete(makeSnapshot(tx), result) }
  }

  private fun raiseComplete(tx: IncomingTx, result: TransferResult) {
    runCatching { listener?.onComplete(makeSnapshot(tx), result) }
  }

  private fun safeSend(frame: WireFrame) {
    runCatching { send(frame) }
  }

  fun dispose() {
    val outgoingCopy: List<OutgoingTx>
    val incomingCopy: List<IncomingTx>
    synchronized(lock) {
      outgoingCopy = outgoing.values.toList()
      incomingCopy = incoming.values.toList()
      outgoing.clear()
      incoming.clear()
      undecided = 0
    }
    for (tx in outgoingCopy) {
      tx.cancelled = true
      tx.completion.complete(TransferResult.cancelled())
    }
    for (tx in incomingCopy) {
      runCatching { tx.sink.abort() }
    }
  }

  private fun digest(input: InputStream): ByteArray {
    val md = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    while (true) {
      val read = input.read(buffer)
      if (read < 0) break
      md.update(buffer, 0, read)
    }
    return md.digest()
  }

  private class CancellationException(message: String) : Exception(message)
}