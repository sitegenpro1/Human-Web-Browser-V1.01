package expo.modules.humanbridgeclient

import expo.modules.humanbridgeclient.protocol.ErrorCode
import expo.modules.humanbridgeclient.protocol.FileOffer
import expo.modules.humanbridgeclient.protocol.ProtocolException
import expo.modules.humanbridgeclient.protocol.SessionMessages
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Protocol-level bounds on FILE_OFFER.
 *
 * These are the guards that keep a hostile or buggy peer from making the app
 * accept a transfer whose declared size is impossible. They run before any sink
 * is allocated, so a rejected offer costs nothing on disk.
 */
class FileOfferValidationTest {

  private fun offer(id: Long, name: String, size: Long, sha: ByteArray = ByteArray(32)): ByteArray =
    SessionMessages.fileOffer(id, name, size, sha)

  @Test
  fun `negative size is rejected`() {
    try {
      SessionMessages.parseFileOffer(offer(1L, "file.bin", -1L))
      fail("negative size must be rejected")
    } catch (e: ProtocolException) {
      assertEquals(ErrorCode.PROTOCOL_VIOLATION, e.code)
    }
  }

  @Test
  fun `size at the sign boundary is rejected`() {
    // 0x8000_0000_0000_0000 encodes as Long.MIN_VALUE.
    try {
      SessionMessages.parseFileOffer(offer(2L, "file.bin", Long.MIN_VALUE))
      fail("Long.MIN_VALUE size must be rejected")
    } catch (e: ProtocolException) {
      assertEquals(ErrorCode.PROTOCOL_VIOLATION, e.code)
    }
  }

  @Test
  fun `zero size is accepted`() {
    val parsed: FileOffer = SessionMessages.parseFileOffer(offer(3L, "empty.txt", 0L))
    assertEquals(0L, parsed.size)
  }

  @Test
  fun `valid size round-trips`() {
    val parsed = SessionMessages.parseFileOffer(offer(4L, "photo.jpg", 5L * 1024 * 1024))
    assertEquals(5L * 1024 * 1024, parsed.size)
    assertEquals("photo.jpg", parsed.name)
  }

  @Test
  fun `wrong hash length is rejected`() {
    try {
      SessionMessages.parseFileOffer(offer(5L, "file.bin", 10L, ByteArray(16)))
      fail("16-byte hash must be rejected")
    } catch (e: ProtocolException) {
      assertTrue(e.code == ErrorCode.HASH_MISMATCH)
    }
  }
}
