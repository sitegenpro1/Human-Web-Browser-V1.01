package expo.modules.humanbridgeclient.crypto

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey

/**
 * The Android device identity: an ECDSA P-256 key pair held non-exportable in
 * the Android Keystore, mirroring the Windows `PcIdentity` posture.
 *
 * - The private key never leaves secure hardware and cannot be exported
 *   (`setIsStrongBoxBacked` is left to the platform; ENCRYPT-only keys are not used).
 * - `publicKeySpki()` returns the exact X.509 SubjectPublicKeyInfo DER blob sent
 *   on the wire (91 bytes for P-256), and the device fingerprint is SHA-256 over
 *   those same bytes.
 * - `sign()` produces IEEE P1363 signatures for the PAIR_RESPONSE handshake.
 *
 * The key is generated lazily on first use and persists across app restarts,
 * so the device keeps a stable fingerprint the PC can recognise later.
 */
class DeviceIdentity(private val keystoreAlias: String = DEFAULT_ALIAS) {

  companion object {
    const val DEFAULT_ALIAS = "HumanBridge-Device-Identity-v1"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
  }

  private val keyStore: KeyStore by lazy {
    KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
  }

  /** Ensures a P-256 key pair exists, generating one if needed. */
  fun ensureKey() {
    if (keyStore.containsAlias(keystoreAlias)) return
    val generator = KeyPairGenerator.getInstance(
      KeyProperties.KEY_ALGORITHM_EC,
      ANDROID_KEYSTORE,
    )
    val spec = KeyGenParameterSpec.Builder(
      keystoreAlias,
      KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY,
    )
      .setAlgorithmParameterSpec(java.security.spec.ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      // Non-exportable: private key material never leaves the Keystore.
      .setUserAuthenticationRequired(false)
      .build()
    generator.initialize(spec)
    generator.generateKeyPair()
  }

  private fun publicKey(): PublicKey {
    ensureKey()
    val entry = keyStore.getEntry(keystoreAlias, null) as? KeyStore.PrivateKeyEntry
      ?: throw IllegalStateException("device identity key not found")
    return entry.certificate.publicKey
  }

  private fun privateKey(): PrivateKey {
    ensureKey()
    val entry = keyStore.getEntry(keystoreAlias, null) as? KeyStore.PrivateKeyEntry
      ?: throw IllegalStateException("device identity key not found")
    return entry.privateKey
  }

  /**
   * The raw X.509 SubjectPublicKeyInfo DER for the device public key. This is the
   * exact byte blob placed in PAIR_REQUEST.publicKey. For a P-256 key it is 91
   * bytes beginning `30 59 30 13 06 07 …`.
   */
  fun publicKeySpki(): ByteArray = publicKey().encoded

  /** SHA-256 over [publicKeySpki] — the stable device fingerprint (32 bytes). */
  fun fingerprint(): ByteArray = BridgeCrypto.fingerprint(publicKeySpki())

  /** Signs [data] with ECDSA-SHA256, returning a 64-byte IEEE P1363 signature. */
  fun sign(data: ByteArray): ByteArray = BridgeCrypto.signP1363(privateKey(), data)
}
