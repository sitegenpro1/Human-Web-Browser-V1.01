package expo.modules.hwbanalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Native-side install-state tests.
 *
 * These pin the only two rules that keep `hwb_first_install` honest: an updated
 * app is never a fresh install, and the event is recorded at most once. Both are
 * pure functions, so they run on a plain JVM.
 *
 * Run: ./gradlew :hwb-analytics:testDebugUnitTest
 */
class InstallStateTest {

  @Test
  fun `a first installation has identical install and update times`() {
    assertTrue(InstallState.isFresh(1_700_000_000_000L, 1_700_000_000_000L))
  }

  @Test
  fun `an updated app is never a fresh install`() {
    // Every Build 6 -> Build 7 user lands here: installed earlier, updated now.
    assertFalse(InstallState.isFresh(1_600_000_000_000L, 1_700_000_000_000L))
  }

  @Test
  fun `a missing or invalid timestamp is not fresh`() {
    assertFalse(InstallState.isFresh(0L, 0L))
    assertFalse(InstallState.isFresh(-1L, -1L))
    assertFalse(InstallState.isFresh(0L, 1_700_000_000_000L))
  }

  @Test
  fun `the event is recorded once and only for a fresh install`() {
    assertTrue(InstallState.shouldRecord(fresh = true, alreadyRecorded = false))
    assertFalse(InstallState.shouldRecord(fresh = true, alreadyRecorded = true))
    assertFalse(InstallState.shouldRecord(fresh = false, alreadyRecorded = false))
    assertFalse(InstallState.shouldRecord(fresh = false, alreadyRecorded = true))
  }

  @Test
  fun `the store is ours, not a Firebase internal`() {
    // Guard rail: touching a Firebase-internal preference file would couple us to
    // an undocumented implementation detail.
    assertEquals("hwb_analytics_install_v1", InstallState.PREFS_NAME)
    assertFalse(InstallState.PREFS_NAME.contains("firebase"))
    assertFalse(InstallState.PREFS_NAME.contains("google"))
  }
}
