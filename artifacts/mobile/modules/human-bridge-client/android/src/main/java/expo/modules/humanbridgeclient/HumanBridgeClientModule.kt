package expo.modules.humanbridgeclient

import android.content.ContentResolver
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import expo.modules.humanbridgeclient.crypto.DeviceIdentity
import expo.modules.humanbridgeclient.network.BridgeConnection
import expo.modules.humanbridgeclient.pairing.PairingEngine
import expo.modules.humanbridgeclient.pairing.PairingEngine.PairingResult
import expo.modules.humanbridgeclient.protocol.ErrorCode
import expo.modules.humanbridgeclient.protocol.Limits
import expo.modules.humanbridgeclient.session.BridgeSession
import expo.modules.humanbridgeclient.session.TransferResult
import expo.modules.humanbridgeclient.session.TransferSnapshot
import expo.modules.humanbridgeclient.storage.HWB_LOCATION
import expo.modules.humanbridgeclient.storage.ReceivedFileStorage
import expo.modules.humanbridgeclient.storage.ReceivedFileStorageFactory
import expo.modules.humanbridgeclient.storage.openReceivedFile as openSavedFile
import expo.modules.humanbridgeclient.storage.shareReceivedFile as shareSavedFile
import expo.modules.humanbridgeclient.trust.TrustedDeviceStore
import expo.modules.humanbridgeclient.util.FileNameSanitizer
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.InputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLSocket

/**
 * Human Bridge client module (Phase 2: secure pairing + live session: text + file transfer).
 *
 * Native (Kotlin) owns the outbound TLS connection, binary framing, Android Keystore crypto,
 * the pairing state machine, the live session (read loop, serialized writes, timers) and the
 * bidirectional file-transfer engine; JavaScript owns UI. The device is always the client —
 * it never binds or listens. Sensitive values (session id, credential, nonces, signatures,
 * private keys, QR secret fields, message contents) are never logged or emitted to JS.
 */
class HumanBridgeClientModule : Module() {

  private val identity by lazy { DeviceIdentity() }
  private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "human-bridge-pairing") }
  private val sessionExecutor = Executors.newCachedThreadPool { r -> Thread(r, "human-bridge-session") }
  private val engineRef = AtomicReference<PairingEngine?>(null)
  private val sessionRef = AtomicReference<BridgeSession?>(null)

  private val trusted by lazy {
    val context = requireNotNull(appContext.reactContext) {
      "HumanBridge requires an Android context"
    }.applicationContext
    TrustedDeviceStore(context)
  }

  private val downloadDir: File by lazy {
    val ctx = requireNotNull(appContext.reactContext).applicationContext
    File(ctx.getExternalFilesDir(null) ?: ctx.filesDir, "HumanBridge").apply { mkdirs() }
  }

  /** Public Downloads backend: MediaStore on API 29+, legacy external storage below. */
  private val storage: ReceivedFileStorage by lazy {
    val ctx = requireNotNull(appContext.reactContext).applicationContext
    ReceivedFileStorageFactory.create(ctx)
  }

  override fun definition() = ModuleDefinition {
    Name("HumanBridgeClient")

    Events(
      "onState", "onApprovalRequired", "onError", "onTrustedDevicesChanged",
      "onConnection", "onText", "onFileOffer", "onTransfer", "onTransferComplete", "onIdleWarning",
    )

    OnDestroy {
      executor.shutdownNow()
      sessionExecutor.shutdownNow()
      sessionRef.get()?.dispose()
      engineRef.get()?.disconnect()
    }

    AsyncFunction("getDeviceIdentity") {
      val fp = identity.fingerprint()
      mapOf(
        "fingerprint" to expo.modules.humanbridgeclient.protocol.Hex.encode(fp),
        "deviceName" to defaultDeviceName(),
      )
    }

    /**
     * Scans [qrJson], dials the PC, and runs the full pairing handshake, emitting
     * `onState` / `onApprovalRequired` as it progresses. On success it keeps the pinned TLS
     * connection open and starts a live [BridgeSession] (text + file transfer), resolving
     * with the negotiated SESSION_ESTABLISHED parameters. Rejects with a safe, non-secret
     * error otherwise.
     */
    AsyncFunction("startPairing") { qrJson: String, deviceName: String ->
      if (sessionRef.get()?.isClosed == false) {
        throw IllegalStateException("session_active")
      }

      val name = deviceName.ifBlank { defaultDeviceName() }

      // Capture the live pinned TLS socket so it can be adopted as a session after pairing.
      var liveSocket: SSLSocket? = null
      val engine = PairingEngine(
        transportFactory = { qr ->
          val (socket, transport) = BridgeConnection.connect(qr)
          liveSocket = socket
          transport
        },
        signer = { payload -> identity.sign(payload) },
        publicKeySpki = { identity.publicKeySpki() },
        keepAliveOnSuccess = true,
      )
      engineRef.set(engine)

      val listener = object : PairingEngine.Listener {
        override fun onState(state: PairingEngine.State, message: String?) {
          val body = mutableMapOf<String, Any?>("state" to state.name.lowercase())
          message?.let { body["message"] = it }
          sendEvent("onState", body)
        }

        override fun onApprovalRequired(host: String) {
          sendEvent("onApprovalRequired", mapOf("host" to host))
        }

        override fun onError(code: Int?, message: String) {
          val body = mutableMapOf<String, Any?>("message" to message)
          code?.let { body["code"] = it }
          sendEvent("onError", body)
        }
      }

      // Run the blocking handshake on the single background thread.
      val result = executor.submit<PairingResult?> {
        engine.runPairing(qrJson, name, listener)
      }.get()

      if (result == null) {
        engineRef.set(null)
        throw IllegalStateException("pairing_failed")
      }

      val qr = result.qr
      trusted.upsert(
        expo.modules.humanbridgeclient.protocol.Hex.encode(qr.pcFingerprint),
        qr.host,
        System.currentTimeMillis(),
      )
      sendEvent("onTrustedDevicesChanged", mapOf("count" to trusted.all().size))
      engineRef.set(null)

      // Adopt the live pinned socket as a session and start its read/timer loops.
      val socket = liveSocket
      if (result.transport == null || socket == null) {
        throw IllegalStateException("session_not_established")
      }
      val session = BridgeSession(
        socket = socket,
        ssl = socket,
        input = socket.inputStream,
        output = socket.outputStream,
        params = result.session,
        isPc = false,
        remoteName = qr.host,
        remoteAddress = qr.ip,
        storage = storage,
        onClosed = { reason, transient ->
          // Single-session invariant: only one live session exists at a time, so clearing
          // the ref is safe (startPairing refuses to start while one is active).
          sessionRef.set(null)
          sendEvent("onConnection", mapOf("status" to "disconnected", "reason" to reason, "transient" to transient))
        },
      )
      session.listener = object : BridgeSession.Listener {
        override fun onDisconnected(reason: String, transient: Boolean) {
          // Delivered via onConnection in onClosed; kept for parity.
        }

        override fun onText(text: String, timestamp: Long) {
          // Never log text. Emit to JS for display only.
          sendEvent("onText", mapOf("text" to text, "timestamp" to timestamp, "direction" to "incoming"))
        }

        override fun onTransfer(snapshot: TransferSnapshot) {
          sendEvent("onTransfer", transferToMap(snapshot))
        }

        override fun onOffer(offer: expo.modules.humanbridgeclient.session.FileOfferInfo) {
          sendEvent(
            "onFileOffer",
            mapOf(
              "id" to offer.id,
              "name" to offer.name,
              "size" to offer.size,
              "sha256" to offer.sha256Hex,
              "remoteName" to offer.remoteName,
            ),
          )
        }

        override fun onTransferComplete(snapshot: TransferSnapshot, result: TransferResult) {
          val saved = result.saved
          sendEvent(
            "onTransferComplete",
            mapOf(
              "transfer" to transferToMap(snapshot),
              "ok" to result.ok,
              "code" to result.code,
              "message" to result.message,
              "finalPath" to result.finalPath,
              "bytes" to result.bytes,
              // Public destination metadata — null unless the file was verified and published.
              "contentUri" to saved?.contentUri,
              "displayName" to saved?.displayName,
              "mimeType" to saved?.mimeType,
              "size" to saved?.size,
              "relativePath" to (saved?.relativePath ?: HWB_LOCATION),
              "fullLocation" to saved?.fullLocation,
            ),
          )
        }

        override fun onIdleWarning(seconds: Int) {
          sendEvent("onIdleWarning", mapOf("seconds" to seconds))
        }
      }
      sessionRef.set(session)
      sessionExecutor.submit { session.start() }
      sendEvent("onConnection", mapOf("status" to "connected", "host" to qr.host))

      val sessionParams = result.session
      mapOf(
        "idleTimeoutSec" to sessionParams.idleTimeoutSec,
        "maxFileBytes" to sessionParams.maxFileBytes,
        "chunkBytes" to sessionParams.chunkBytes,
        "windowBytes" to sessionParams.windowBytes,
        "maxTextBytes" to sessionParams.maxTextBytes,
        "capabilities" to sessionParams.capabilities,
      )
    }

    Function("approvePairing") {
      engineRef.get()?.approvePairing() ?: false
    }

    Function("declinePairing") {
      engineRef.get()?.declinePairing() ?: false
    }

    /** Sends a text message. Delivered only once written to the socket (no optimistic ack). */
    Function("sendText") { text: String ->
      val session = sessionRef.get() ?: throw IllegalStateException("not_connected")
      sessionExecutor.submit {
        try {
          session.sendText(text)
          sendEvent("onText", mapOf("text" to text, "timestamp" to System.currentTimeMillis(), "direction" to "outgoing", "delivered" to true))
        } catch (e: Exception) {
          sendEvent("onError", mapOf("message" to (e.message ?: "send failed")))
        }
      }
      Unit
    }

    /**
     * Sends a file. [source] is a local file path or a content:// URI. The file is hashed
     * (SHA-256), offered to the PC, and streamed on acceptance; completion is reported via
     * `onTransferComplete` once the receiver acknowledges (Delivered == receiver FILE_RESULT Ok).
     */
    Function("sendFile") { source: String, displayName: String? ->
      val session = sessionRef.get() ?: throw IllegalStateException("not_connected")
      val resolver = appContext.reactContext?.contentResolver
      val resolved = resolveSource(source, resolver) ?: throw FileNotFoundException("file_not_found")
      sessionExecutor.submit {
        try {
          session.sendFile(resolved.name, resolved.size, resolved.open)
        } catch (e: Exception) {
          sendEvent("onError", mapOf("message" to (e.message ?: "send failed")))
        }
      }
      Unit
    }

    Function("acceptFile") { id: Long ->
      val session = sessionRef.get() ?: throw IllegalStateException("not_connected")
      sessionExecutor.submit {
        try {
          session.acceptIncoming(id)
        } catch (e: Exception) {
          sendEvent("onError", mapOf("message" to (e.message ?: "accept failed")))
        }
      }
      Unit
    }

    Function("rejectFile") { id: Long ->
      val session = sessionRef.get() ?: throw IllegalStateException("not_connected")
      sessionExecutor.submit { session.rejectIncoming(id) }
      Unit
    }

    Function("cancelTransfer") { id: Long ->
      val session = sessionRef.get() ?: throw IllegalStateException("not_connected")
      sessionExecutor.submit { session.cancelTransfer(id, "cancelled by user") }
      Unit
    }

    /** Ends the live session cleanly (sends BYE). */
    Function("disconnect") {
      sessionRef.get()?.close("client disconnect")
      sessionRef.set(null)
      engineRef.get()?.disconnect()
      engineRef.set(null)
      Unit
    }

    Function("getTrustedDevices") {
      trusted.all().map {
        mapOf("fingerprint" to it.fingerprintHex, "host" to it.host, "lastSeen" to it.lastSeen)
      }
    }

    Function("removeTrustedDevice") { fingerprint: String ->
      trusted.remove(fingerprint).also { removed ->
        if (removed) sendEvent("onTrustedDevicesChanged", mapOf("count" to trusted.all().size))
      }
    }

    Function("isPairingActive") {
      engineRef.get() != null
    }

    Function("isConnected") {
      sessionRef.get()?.isClosed == false
    }

    /**
     * Whether received files can be written to the public Downloads folder.
     * False only on API 24–28 with WRITE_EXTERNAL_STORAGE denied; the UI must then ask
     * for the permission instead of silently falling back to app-private storage.
     */
    Function("isReceiveStorageReady") {
      storage.isReady()
    }

    /** Deletes partial/pending records left by a crash. Safe to call on every screen open. */
    Function("cleanupStaleReceives") {
      runCatching { storage.cleanupStale() }
      Unit
    }

    /** Opens a received file. Returns ok | no_app | invalid. */
    Function("openReceivedFile") { uri: String, mimeType: String ->
      val ctx = requireNotNull(appContext.reactContext).applicationContext
      openSavedFile(ctx, uri, mimeType)
    }

    /** Shares a received file through the system share sheet. Returns ok | no_app | invalid. */
    Function("shareReceivedFile") { uri: String, mimeType: String ->
      val ctx = requireNotNull(appContext.reactContext).applicationContext
      shareSavedFile(ctx, uri, mimeType)
    }
  }

  private data class ResolvedSource(val name: String, val size: Long, val open: () -> InputStream)

  /**
   * Resolves a local path or content:// URI to (name, size, open-factory).
   *
   * `sendFile` opens its input TWICE (once to SHA-256, once to stream), so a stream must be
   * re-openable and its size exact. A content:// URI is not reliably re-openable and may
   * report size -1, so we spool it once to a temp file and hand back a real file path.
   */
  private fun resolveSource(source: String, resolver: ContentResolver?): ResolvedSource? {
    return if (source.startsWith("content://")) {
      val r = resolver ?: return null
      val uri = Uri.parse(source)
      val meta = queryDisplayName(r, uri)
      val name = FileNameSanitizer.sanitize(meta?.first ?: "file")
      val cache = requireNotNull(appContext.reactContext).applicationContext.cacheDir
      val tmp = File.createTempFile("hb-send-", ".bin", cache)
      val size = r.openInputStream(uri)?.use { input ->
        tmp.outputStream().use { out -> input.copyTo(out, 64 * 1024) }
        tmp.length()
      } ?: return null
      ResolvedSource(name, size) { FileInputStream(tmp) }
    } else {
      val file = File(source)
      if (!file.exists()) return null
      ResolvedSource(FileNameSanitizer.sanitize(file.name), file.length()) { FileInputStream(file) }
    }
  }

  private fun queryDisplayName(resolver: ContentResolver, uri: Uri): Pair<String, Long>? {
    return try {
      resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
          val name = c.getString(0) ?: "file"
          val size = if (!c.isNull(1)) c.getLong(1) else -1L
          name to size
        } else {
          null
        }
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun transferToMap(s: TransferSnapshot): Map<String, Any?> = mapOf(
    "id" to s.id,
    "name" to s.name,
    "size" to s.size,
    "transferred" to s.transferred,
    "progress" to s.progress,
    "direction" to s.direction.name.lowercase(),
    "status" to s.status.name.lowercase(),
    "error" to s.error,
    "updatedAt" to s.updatedAt,
  )

  private fun defaultDeviceName(): String =
    "${Build.MANUFACTURER ?: "Android"} ${Build.MODEL ?: "device"}".trim()
}
