package expo.modules.humanbridgeclient

import android.os.Build
import expo.modules.humanbridgeclient.crypto.DeviceIdentity
import expo.modules.humanbridgeclient.network.BridgeConnection
import expo.modules.humanbridgeclient.pairing.PairingEngine
import expo.modules.humanbridgeclient.pairing.PairingEngine.PairingResult
import expo.modules.humanbridgeclient.trust.TrustedDeviceStore
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

/**
 * Human Bridge client module (Phase 1: native secure pairing only).
 *
 * Native (Kotlin) owns the outbound TLS connection, binary framing, Android
 * Keystore crypto and the pairing state machine; JavaScript owns UI. The device
 * is always the client — it never binds or listens. Sensitive values (session
 * id, credential, nonces, signatures, private keys, QR secret fields) are never
 * logged or emitted to JS; only the PC hostname, coarse state, and error codes
 * cross the bridge.
 *
 * File transfer is intentionally NOT implemented in this phase.
 */
class HumanBridgeClientModule : Module() {

  private val identity by lazy { DeviceIdentity() }
  private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "human-bridge-pairing") }
  private val engineRef = AtomicReference<PairingEngine?>(null)

  private val trusted by lazy {
    val context = requireNotNull(appContext.reactContext) {
      "HumanBridge requires an Android context"
    }.applicationContext
    TrustedDeviceStore(context)
  }

  override fun definition() = ModuleDefinition {
    Name("HumanBridgeClient")

    Events("onState", "onApprovalRequired", "onError", "onTrustedDevicesChanged")

    OnDestroy {
      executor.shutdownNow()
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
     * Scans [qrJson], dials the PC, and runs the full pairing handshake,
     * emitting `onState` / `onApprovalRequired` as it progresses. Resolves with
     * the negotiated SESSION_ESTABLISHED parameters on success; rejects with a
     * safe, non-secret error otherwise.
     */
    AsyncFunction("startPairing") { qrJson: String, deviceName: String ->
      val name = deviceName.ifBlank { defaultDeviceName() }
      val engine = PairingEngine(
        transportFactory = { qr ->
          // Creates the socket and completes the TLS handshake (pinning the
          // server cert to qr.tlsFingerprint) before returning.
          BridgeConnection.connect(qr).second
        },
        signer = { payload -> identity.sign(payload) },
        publicKeySpki = { identity.publicKeySpki() },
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
          // Protocol error codes + server text only; never any secret material.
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

      // Reuse the already-validated QR payload (parsed exactly once inside the
      // engine) — no second parse, so no expiry re-check race.
      val qr = result.qr
      trusted.upsert(
        expo.modules.humanbridgeclient.protocol.Hex.encode(qr.pcFingerprint),
        qr.host,
        System.currentTimeMillis(),
      )
      sendEvent("onTrustedDevicesChanged", mapOf("count" to trusted.all().size))

      engineRef.set(null)
      val session = result.session
      mapOf(
        "idleTimeoutSec" to session.idleTimeoutSec,
        "maxFileBytes" to session.maxFileBytes,
        "chunkBytes" to session.chunkBytes,
        "windowBytes" to session.windowBytes,
        "maxTextBytes" to session.maxTextBytes,
        "capabilities" to session.capabilities,
      )
    }

    Function("approvePairing") {
      engineRef.get()?.approvePairing() ?: false
    }

    Function("declinePairing") {
      engineRef.get()?.declinePairing() ?: false
    }

    Function("disconnect") {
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
  }

  private fun defaultDeviceName(): String =
    "${Build.MANUFACTURER ?: "Android"} ${Build.MODEL ?: "device"}".trim()
}
