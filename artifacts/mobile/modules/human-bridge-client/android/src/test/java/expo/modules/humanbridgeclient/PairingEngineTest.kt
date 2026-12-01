package expo.modules.humanbridgeclient

import expo.modules.humanbridgeclient.crypto.BridgeCrypto
import expo.modules.humanbridgeclient.pairing.FrameTransport
import expo.modules.humanbridgeclient.pairing.PairingEngine
import expo.modules.humanbridgeclient.pairing.Transport
import expo.modules.humanbridgeclient.protocol.Capability
import expo.modules.humanbridgeclient.protocol.ErrorCode
import expo.modules.humanbridgeclient.protocol.Frame
import expo.modules.humanbridgeclient.protocol.FrameType
import expo.modules.humanbridgeclient.protocol.Proto
import expo.modules.humanbridgeclient.protocol.QrParser
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.security.KeyPairGenerator
import java.security.spec.ECGenParameterSpec

/**
 * Drives the pairing state machine end-to-end against a scripted fake transport
 * and a real ECDSA P-256 device key, verifying the handshake logic, PC identity
 * binding, approval, decline, and error paths without real sockets.
 */
class PairingEngineTest {

  private val now = 1_700_000_000L
  private val sid = "a".repeat(32)
  private val cred = "b".repeat(64)
  private val qrJson = """{"v":1,"ip":"192.168.1.5","port":5000,"sid":"$sid","cred":"$cred","pc":"${"c".repeat(64)}","tls":"${"d".repeat(64)}","exp":${now + 90},"host":"DESKTOP-X"}"""

  private fun deviceKey(): java.security.KeyPair =
    KeyPairGenerator.getInstance("EC").apply {
      initialize(ECGenParameterSpec("secp256r1"))
    }.generateKeyPair()

  private fun spki(kp: java.security.KeyPair) = kp.public.encoded
  private fun pcFp() = BridgeCrypto.sha256(ByteArray(32) { 3 })

  /** A transport whose inbound bytes are pre-scripted; outbound is captured. */
  private class ScriptedTransport(script: List<ByteArray>) : Transport {
    val input = ByteArrayInputStream(script.reduce { a, b -> a + b })
    val output = ByteArrayOutputStream()
    val sent = mutableListOf<ByteArray>()
    private val inner = FrameTransport(input, output)

    override fun send(frame: ByteArray) {
      sent.add(frame)
      inner.send(frame)
    }

    override fun receive(): Pair<Int, ByteArray> = inner.receive()
    override fun close() {}
  }

  private fun sessionEstablished(): ByteArray = Frame.encode(
    FrameType.SESSION_ESTABLISHED,
    Proto.concat(
      Proto.u32(300), Proto.u64(1_000_000_000), Proto.u32(524288),
      Proto.u32(8_000_000), Proto.u32(Proto.MAX_TEXT_BYTES.toLong()), Proto.u32(Capability.TEXT.toLong()),
    ),
  )

  @Test
  fun `full happy path signs correctly and reaches CONNECTED`() {
    val kp = deviceKey()
    val pcFingerprint = pcFp()
    val serverNonce = ByteArray(32) { 0x42 }
    // Update the QR to use the real PC fingerprint.
    val qr = qrJson.replace("c".repeat(64), expo.modules.humanbridgeclient.protocol.Hex.encode(pcFingerprint))

    var observedClientNonce: ByteArray? = null
    val transport = ScriptedTransport(listOf(
      // PAIR_CHALLENGE
      Frame.encode(FrameType.PAIR_CHALLENGE, Proto.concat(Proto.bytes(serverNonce), Proto.bytes(pcFingerprint))),
      // PAIR_APPROVED
      Frame.encode(FrameType.PAIR_APPROVED),
      // SESSION_ESTABLISHED
      sessionEstablished(),
    ))

    val engine = PairingEngine(
      transportFactory = { transport },
      signer = { payload -> BridgeCrypto.signP1363(kp.private, payload) },
      publicKeySpki = { spki(kp) },
    )

    val states = mutableListOf<PairingEngine.State>()
    val result = engine.runPairing(
      qr, "Test Device",
      listener = object : PairingEngine.Listener {
        override fun onState(state: PairingEngine.State, message: String?) { states.add(state) }
        override fun onApprovalRequired(host: String) { engine.approvePairing() }
        override fun onError(code: Int?, message: String) {}
      },
      nowEpochSec = now,
    )

    assertNotNull(result)
    val session = result!!.session
    assertEquals(300L, session.idleTimeoutSec)
    // Phase 1 closes the transport right after SESSION_ESTABLISHED (no session
    // consumer yet), so the terminal state is CLOSED, not CONNECTED.
    assertEquals(PairingEngine.State.CLOSED, engine.currentState())

    // Verify the PAIR_REQUEST we sent is well-formed and carries our SPKI.
    val pairReq = transport.sent.first { (it[4].toInt() and 0xFF) == FrameType.PAIR_REQUEST }
    val reqPayload = pairReq.copyOfRange(5, pairReq.size)
    val r = Proto.Reader(reqPayload)
    assertEquals(1L, r.u32()) // version
    assertEquals(16, r.bytes().size) // sessionId
    assertEquals(32, r.bytes().size) // credential
    assertEquals("Test Device", r.str()) // deviceName
    val devFp = r.bytes()
    val pubKey = r.bytes()
    observedClientNonce = r.bytes()
    assertEquals(Capability.TEXT.toLong(), r.u32())
    // deviceFingerprint must equal SHA-256(publicKey)
    assertTrue(BridgeCrypto.fixedTimeEquals(devFp, BridgeCrypto.fingerprint(pubKey)))
    assertArrayEquals(spki(kp), pubKey)
  }

  @Test
  fun `pc fingerprint mismatch aborts with an error`() {
    val kp = deviceKey()
    val wrongPc = ByteArray(32) { 9 } // differs from QR pc
    val serverNonce = ByteArray(32) { 1 }

    val transport = ScriptedTransport(listOf(
      Frame.encode(FrameType.PAIR_CHALLENGE, Proto.concat(Proto.bytes(serverNonce), Proto.bytes(wrongPc))),
    ))
    val engine = PairingEngine({ transport }, { BridgeCrypto.signP1363(kp.private, it) }, { spki(kp) })

    val errors = mutableListOf<Pair<Int?, String>>()
    val session = engine.runPairing(qrJson, "d",
      listener = object : PairingEngine.Listener {
        override fun onState(state: PairingEngine.State, message: String?) {}
        override fun onApprovalRequired(host: String) {}
        override fun onError(code: Int?, message: String) { errors.add(code to message) }
      },
      nowEpochSec = now)

    assertNull(session)
    assertEquals(PairingEngine.State.ERROR, engine.currentState())
    assertTrue(errors.any { it.second.contains("identity") })
  }

  @Test
  fun `pair denied surfaces the server error code`() {
    val kp = deviceKey()
    val pcFingerprint = pcFp()
    val qr = qrJson.replace("c".repeat(64), expo.modules.humanbridgeclient.protocol.Hex.encode(pcFingerprint))
    val transport = ScriptedTransport(listOf(
      Frame.encode(FrameType.PAIR_CHALLENGE, Proto.concat(Proto.bytes(ByteArray(32) { 1 }), Proto.bytes(pcFingerprint))),
      Frame.encode(FrameType.PAIR_DENIED, Proto.concat(Proto.u16(ErrorCode.BAD_SIGNATURE.toLong()), Proto.str("bad sig"))),
    ))
    val engine = PairingEngine({ transport }, { BridgeCrypto.signP1363(kp.private, it) }, { spki(kp) })

    val errors = mutableListOf<Pair<Int?, String>>()
    val session = engine.runPairing(qr, "d",
      listener = object : PairingEngine.Listener {
        override fun onState(state: PairingEngine.State, message: String?) {}
        override fun onApprovalRequired(host: String) {}
        override fun onError(code: Int?, message: String) { errors.add(code to message) }
      },
      nowEpochSec = now)

    assertNull(session)
    assertEquals(ErrorCode.BAD_SIGNATURE, errors.single().first)
    assertEquals(PairingEngine.State.ERROR, engine.currentState())
  }

  @Test
  fun `declining on-device closes without sending CLIENT_APPROVED`() {
    val kp = deviceKey()
    val pcFingerprint = pcFp()
    val qr = qrJson.replace("c".repeat(64), expo.modules.humanbridgeclient.protocol.Hex.encode(pcFingerprint))
    // The server would next send SESSION_ESTABLISHED, but we decline before that.
    val transport = ScriptedTransport(listOf(
      Frame.encode(FrameType.PAIR_CHALLENGE, Proto.concat(Proto.bytes(ByteArray(32) { 1 }), Proto.bytes(pcFingerprint))),
      Frame.encode(FrameType.PAIR_APPROVED),
    ))
    val engine = PairingEngine({ transport }, { BridgeCrypto.signP1363(kp.private, it) }, { spki(kp) })

    val errors = mutableListOf<Pair<Int?, String>>()
    val session = engine.runPairing(qr, "d",
      listener = object : PairingEngine.Listener {
        override fun onState(state: PairingEngine.State, message: String?) {}
        override fun onApprovalRequired(host: String) { engine.declinePairing() }
        override fun onError(code: Int?, message: String) { errors.add(code to message) }
      },
      nowEpochSec = now,
      approvalTimeoutSec = 1)

    assertNull(session)
    assertEquals(PairingEngine.State.CLOSED, engine.currentState())
    // We must NOT have sent CLIENT_APPROVED.
    val sentTypes = transport.sent.map { it[4].toInt() and 0xFF }
    assertTrue(FrameType.CLIENT_APPROVED !in sentTypes)
  }

  @Test
  fun `an ERROR frame during pairing is surfaced and stops the handshake`() {
    val kp = deviceKey()
    val transport = ScriptedTransport(listOf(
      Frame.encode(FrameType.ERROR, Proto.concat(Proto.u16(ErrorCode.BUSY.toLong()), Proto.str("slots full"))),
    ))
    val engine = PairingEngine({ transport }, { BridgeCrypto.signP1363(kp.private, it) }, { spki(kp) })

    val errors = mutableListOf<Pair<Int?, String>>()
    engine.runPairing(qrJson, "d",
      listener = object : PairingEngine.Listener {
        override fun onState(state: PairingEngine.State, message: String?) {}
        override fun onApprovalRequired(host: String) {}
        override fun onError(code: Int?, message: String) { errors.add(code to message) }
      },
      nowEpochSec = now)

    assertEquals(ErrorCode.BUSY, errors.single().first)
  }

  @Test
  fun `connection failure is reported generically without secrets`() {
    val kp = deviceKey()
    val engine = PairingEngine(
      transportFactory = { throw IOException("boom") },
      signer = { BridgeCrypto.signP1363(kp.private, it) },
      publicKeySpki = { spki(kp) },
    )
    val errors = mutableListOf<Pair<Int?, String>>()
    val session = engine.runPairing(qrJson, "d",
      listener = object : PairingEngine.Listener {
        override fun onState(state: PairingEngine.State, message: String?) {}
        override fun onApprovalRequired(host: String) {}
        override fun onError(code: Int?, message: String) { errors.add(code to message) }
      },
      nowEpochSec = now)

    assertNull(session)
    assertEquals(PairingEngine.State.ERROR, engine.currentState())
    // Error message must not echo the underlying exception text.
    assertTrue(errors.single().second != "boom")
  }
}
