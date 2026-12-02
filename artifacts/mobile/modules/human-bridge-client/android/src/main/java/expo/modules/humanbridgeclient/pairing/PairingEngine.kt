package expo.modules.humanbridgeclient.pairing

import expo.modules.humanbridgeclient.crypto.BridgeCrypto
import expo.modules.humanbridgeclient.protocol.Capability
import expo.modules.humanbridgeclient.protocol.ErrorCode
import expo.modules.humanbridgeclient.protocol.Frame
import expo.modules.humanbridgeclient.protocol.FrameType
import expo.modules.humanbridgeclient.protocol.QrParser
import expo.modules.humanbridgeclient.protocol.QrPayload
import java.io.EOFException
import java.io.IOException
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Drives the outbound-only pairing handshake against the PC listener.
 *
 * Sequence (Android = client):
 *   TCP connect → TLS handshake (pin server cert to QR `tls`) →
 *   PAIR_REQUEST → PAIR_CHALLENGE (verify QR `pc`) → PAIR_RESPONSE (P1363 sig) →
 *   [PAIR_APPROVED | PAIR_DENIED] → [Android approval] → CLIENT_APPROVED →
 *   SESSION_ESTABLISHED.
 *
 * The device never listens or accepts connections; it only dials out. Sensitive
 * values (session id, credential, nonces, signature, private key) are never
 * logged — only coarse state transitions and error codes reach the callback.
 */
class PairingEngine(
  private val transportFactory: (QrPayload) -> Transport,
  private val signer: (payload: ByteArray) -> ByteArray,
  private val publicKeySpki: () -> ByteArray,
  private val random: SecureRandom = SecureRandom(),
  private val keepAliveOnSuccess: Boolean = false,
) {

  enum class State {
    IDLE, CONNECTING, TLS, PAIRING, AWAITING_APPROVAL, CONNECTED, CLOSED, ERROR,
  }

  interface Listener {
    fun onState(state: State, message: String?)
    fun onApprovalRequired(host: String)
    fun onError(code: Int?, message: String)
  }

  private val state = AtomicReference(State.IDLE)

  // Per-invocation approval gate. Created fresh for each runPairing so the
  // engine is safely single-use per call and cannot "approve" from stale state.
  private val approvalGate = AtomicReference<ApprovalGate?>(null)

  private class ApprovalGate {
    val latch = CountDownLatch(1)
    val result = AtomicReference<Boolean?>(null)
  }

  // Transport is owned by runPairing for the duration of the handshake and is
  // always closed before runPairing returns (Phase 1 has no session consumer).
  private var socket: Transport? = null

  fun currentState(): State = state.get()

  /**
   * Runs the full pairing handshake to completion, returning the negotiated
   * SESSION_ESTABLISHED parameters together with the validated QR payload.
   *
   * In Phase 1 there is no active-session consumer (no text/file transfer yet),
   * so the transport is closed before returning on EVERY path — success,
   * failure, decline and timeout alike. No socket/FD is left open.
   *
   * @param pairingTimeoutSec the QR `exp`-bounded window, clamped 60–120.
   */
  data class PairingResult(val session: Frame.SessionParams, val qr: QrPayload, val transport: Transport?)

  /**
   * When true, the transport is NOT closed after SESSION_ESTABLISHED; it is returned in
   * [PairingResult.transport] for the caller to adopt as a live [BridgeSession]. Phase 1
   * behaviour (close immediately) is preserved when false.
   */
  private val keepAlive: Boolean = keepAliveOnSuccess
  private var keptOpen = false

  @Synchronized
  fun runPairing(
    qrJson: String,
    deviceName: String,
    listener: Listener,
    nowEpochSec: Long = System.currentTimeMillis() / 1000,
    pairingTimeoutSec: Long = DEFAULT_PAIRING_TIMEOUT_SEC,
    approvalTimeoutSec: Long = CLIENT_APPROVED_TIMEOUT_SEC,
  ): PairingResult? {
    // Single-use, short-lived: never persisted, never logged. Parsed exactly
    // once here and reused for the trust upsert (no expiry re-check race).
    val qr = QrParser.parse(qrJson, nowEpochSec = nowEpochSec)

    val gate = ApprovalGate()
    approvalGate.set(gate)

    val clamped = pairingTimeoutSec.coerceIn(MIN_PAIRING_TIMEOUT_SEC, MAX_PAIRING_TIMEOUT_SEC)
    val deadlineMs = System.currentTimeMillis() + clamped * 1000

    try {
      setState(listener, State.CONNECTING)
      val transport = try {
        setState(listener, State.TLS)
        transportFactory(qr)
      } catch (e: IOException) {
        return fail(listener, null, "connection failed")
      } catch (e: Exception) {
        // Includes TLS pin failures — reported generically, never echoing secrets.
        return fail(listener, null, "secure connection failed")
      }
      socket = transport

      setState(listener, State.PAIRING)

      val clientNonce = ByteArray(32).also { random.nextBytes(it) }
      val spki = publicKeySpki()
      val deviceFingerprint = BridgeCrypto.fingerprint(spki)

      // Phase 2 advertises Text and Files.
      val capabilities = Capability.TEXT or Capability.FILES
      val request = Frame.pairRequest(
        version = QrParser.PROTOCOL_VERSION,
        sessionId = qr.sessionId,
        credential = qr.credential,
        deviceName = deviceName,
        deviceFingerprint = deviceFingerprint,
        publicKey = spki,
        clientNonce = clientNonce,
        capabilities = capabilities,
      )
      transport.send(Frame.encode(FrameType.PAIR_REQUEST, request))

      // Await PAIR_CHALLENGE within the remaining window.
      val challengeDeadline = minOf(deadlineMs, System.currentTimeMillis() + CHALLENGE_WAIT_SEC * 1000)
      val (type, payload) = receiveWithin(transport, challengeDeadline)
        ?: return fail(listener, null, "no response from PC")

      when (type) {
        FrameType.PAIR_CHALLENGE -> {
          val challenge = Frame.readChallenge(payload)
          // Bind the pairing to the long-term PC identity from the QR.
          if (!BridgeCrypto.fixedTimeEquals(challenge.pcFingerprint, qr.pcFingerprint)) {
            return fail(listener, null, "PC identity mismatch")
          }
          // Sign the exact PairSignaturePayload with the device key.
          val signed = BridgeCrypto.pairSignaturePayload(
            sessionId = qr.sessionId,
            clientNonce = clientNonce,
            serverNonce = challenge.serverNonce,
            pcFingerprint = qr.pcFingerprint,
            credential = qr.credential,
          )
          val signature = signer(signed)
          transport.send(Frame.encode(FrameType.PAIR_RESPONSE, Frame.pairResponse(signature)))
        }
        FrameType.ERROR -> {
          val (code, message) = Frame.readError(payload)
          return fail(listener, code, message)
        }
        else -> return fail(listener, ErrorCode.PROTOCOL_VIOLATION, "unexpected frame during pairing")
      }

      // Await PC approval: PAIR_APPROVED or PAIR_DENIED (44s inside 45s on PC).
      val approvalDeadline = minOf(deadlineMs, System.currentTimeMillis() + PC_APPROVAL_WAIT_SEC * 1000)
      val (t2, p2) = receiveWithin(transport, approvalDeadline)
        ?: return fail(listener, null, "no approval response from PC")

      when (t2) {
        FrameType.PAIR_DENIED -> {
          val (code, message) = Frame.readDenied(p2)
          return fail(listener, code, message)
        }
        FrameType.PAIR_APPROVED -> {
          // PC approved; now the Android user must confirm.
          setState(listener, State.AWAITING_APPROVAL)
          listener.onApprovalRequired(qr.host)
        }
        FrameType.ERROR -> {
          val (code, message) = Frame.readError(p2)
          return fail(listener, code, message)
        }
        else -> return fail(listener, ErrorCode.PROTOCOL_VIOLATION, "unexpected frame awaiting approval")
      }

      // Wait for the on-device approval decision (server allows 30s for CLIENT_APPROVED).
      val decision = gate.latch.await(approvalTimeoutSec, TimeUnit.SECONDS) && gate.result.get() == true
      if (!decision) {
        // Decline/timeout: close without sending CLIENT_APPROVED.
        setState(listener, State.CLOSED)
        listener.onError(ErrorCode.APPROVAL_TIMEOUT, "pairing not approved on device")
        return null
      }

      transport.send(Frame.encode(FrameType.CLIENT_APPROVED))

      val (t3, p3) = receiveWithin(transport, deadlineMs)
        ?: return fail(listener, null, "no session confirmation from PC")

      when (t3) {
        FrameType.SESSION_ESTABLISHED -> {
          val session = Frame.readSessionEstablished(p3)
          setState(listener, State.CONNECTED)
          if (keepAlive) {
            // Phase 2: hand the live transport to the session; do NOT close it here.
            keptOpen = true
            return PairingResult(session, qr, transport)
          }
          // Phase 1: no session consumer. Close now so no socket/FD leaks.
          closeTransport()
          setState(listener, State.CLOSED)
          return PairingResult(session, qr, null)
        }
        FrameType.ERROR -> {
          val (code, message) = Frame.readError(p3)
          return fail(listener, code, message)
        }
        else -> return fail(listener, ErrorCode.PROTOCOL_VIOLATION, "unexpected frame at session establishment")
      }
    } catch (e: IOException) {
      return fail(listener, null, "connection lost")
    } catch (e: Exception) {
      return fail(listener, null, "pairing failed")
    } finally {
      approvalGate.set(null)
      // Guarantee no socket/FD leak on any path — unless we deliberately kept it open to
      // hand off to a live session (Phase 2 keep-alive).
      if (!keptOpen) closeTransport()
    }
  }

  /** Closes the transport, if any. Safe to call multiple times. */
  fun disconnect() {
    closeTransport()
  }

  /** Records the on-device approval decision and releases the handshake. */
  fun approvePairing(): Boolean {
    val gate = approvalGate.get() ?: return false
    gate.result.set(true)
    gate.latch.countDown()
    return true
  }

  /** Declines on-device; the handshake closes without CLIENT_APPROVED. */
  fun declinePairing(): Boolean {
    val gate = approvalGate.get() ?: return false
    gate.result.set(false)
    gate.latch.countDown()
    return true
  }

  private fun receiveWithin(transport: Transport, deadlineMs: Long): Pair<Int, ByteArray>? {
    val remainingMs = deadlineMs - System.currentTimeMillis()
    if (remainingMs <= 0) return null
    // Socket-level SO_TIMEOUT is configured by the real transport; here we bound
    // the logical wait and treat any exception as a timeout/failure.
    return try {
      transport.receive()
    } catch (e: EOFException) {
      null
    } catch (e: IOException) {
      null
    }
  }

  private fun setState(listener: Listener, next: State, message: String? = null) {
    state.set(next)
    listener.onState(next, message)
  }

  private fun fail(listener: Listener, code: Int?, message: String): PairingResult? {
    setState(listener, State.ERROR, message)
    listener.onError(code, message)
    return null
  }

  private fun closeTransport() {
    runCatching { socket?.close() }
    socket = null
  }

  companion object {
    const val DEFAULT_PAIRING_TIMEOUT_SEC = 90L
    const val MIN_PAIRING_TIMEOUT_SEC = 60L
    const val MAX_PAIRING_TIMEOUT_SEC = 120L
    const val CLIENT_APPROVED_TIMEOUT_SEC = 30L
    const val CHALLENGE_WAIT_SEC = 20L
    const val PC_APPROVAL_WAIT_SEC = 45L
  }
}
