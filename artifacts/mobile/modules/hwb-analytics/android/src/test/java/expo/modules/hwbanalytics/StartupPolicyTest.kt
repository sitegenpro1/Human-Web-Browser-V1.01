package expo.modules.hwbanalytics

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Tests for the startup gate that decides whether `first_open` may be recorded.
 *
 * These are JVM tests: StartupPolicy.resolve() and regionFromLocale() are pure,
 * and the stored-preference paths run against an in-memory fake, so no device or
 * emulator is needed.
 *
 * Run: ./gradlew :hwb-analytics:testDebugUnitTest
 *
 * The policy table is mirrored in TypeScript (lib/analyticsConsent.ts) and the
 * region list is checked for drift by lib/__tests__/startupPolicy.test.mjs.
 */
class StartupPolicyTest {

  /** Minimal in-memory SharedPreferences: only string reads matter here. */
  private class FakePrefs(private val values: Map<String, String>) : SharedPreferences {
    override fun getString(key: String?, defValue: String?): String? = values[key] ?: defValue
    override fun getAll(): MutableMap<String, *> = HashMap(values)
    override fun getStringSet(key: String?, defValues: MutableSet<String>?) = defValues
    override fun getInt(key: String?, defValue: Int) = defValue
    override fun getLong(key: String?, defValue: Long) = defValue
    override fun getFloat(key: String?, defValue: Float) = defValue
    override fun getBoolean(key: String?, defValue: Boolean) = defValue
    override fun contains(key: String?) = values.containsKey(key)
    override fun edit(): SharedPreferences.Editor = throw UnsupportedOperationException("read-only fake")
    override fun registerOnSharedPreferenceChangeListener(
      listener: SharedPreferences.OnSharedPreferenceChangeListener?,
    ) = Unit
    override fun unregisterOnSharedPreferenceChangeListener(
      listener: SharedPreferences.OnSharedPreferenceChangeListener?,
    ) = Unit
  }

  private fun prefs(vararg pairs: Pair<String, String>) = FakePrefs(pairs.toMap())

  // --- fresh installation, no stored decision ------------------------------

  @Test
  fun `fresh install outside the consent regions records first_open`() {
    assertTrue(StartupPolicy.resolve(null, "PK"))
    assertTrue(StartupPolicy.resolve(null, "US"))
    assertTrue(StartupPolicy.resolve(null, "IN"))
  }

  @Test
  fun `fresh install inside a consent region never records first_open`() {
    for (region in listOf("DE", "FR", "IT", "ES", "NL", "IE", "SE", "PL", "GB", "UK", "CH", "NO", "IS")) {
      assertFalse("$region must require consent", StartupPolicy.resolve(null, region))
    }
  }

  @Test
  fun `an unknown or missing region is treated as requiring consent`() {
    assertFalse(StartupPolicy.resolve(null, null))
    assertFalse(StartupPolicy.resolve(null, ""))
    assertFalse(StartupPolicy.resolve(null, "ZZ"))
    assertFalse(StartupPolicy.resolve(null, "P"))
  }

  @Test
  fun `region matching is case insensitive and trimmed`() {
    assertFalse(StartupPolicy.resolve(null, "de"))
    assertFalse(StartupPolicy.resolve(null, "  fr "))
    assertTrue(StartupPolicy.resolve(null, "pk"))
  }

  // --- stored decisions win ------------------------------------------------

  @Test
  fun `an explicit opt-out wins in every region`() {
    for (region in listOf("PK", "US", "DE", "FR", null)) {
      assertFalse("denied must stay off in $region", StartupPolicy.resolve("denied", region))
    }
  }

  @Test
  fun `an explicit opt-in enables collection even in a consent region`() {
    assertTrue(StartupPolicy.resolve("granted", "DE"))
    assertTrue(StartupPolicy.resolve("granted", "GB"))
    assertTrue(StartupPolicy.resolve("granted", null))
  }

  @Test
  fun `an unrecognised stored value is treated as no decision`() {
    assertTrue(StartupPolicy.resolve("yes", "PK"))
    assertFalse(StartupPolicy.resolve("", "DE"))
  }

  // --- region extraction ---------------------------------------------------

  @Test
  fun `region is read from the locale the same way the JS layer reads it`() {
    assertEquals("PK", StartupPolicy.regionFromLocale("en-PK"))
    assertEquals("DE", StartupPolicy.regionFromLocale("de-DE"))
    assertEquals("TW", StartupPolicy.regionFromLocale("zh-Hant-TW"))
    assertEquals("GB", StartupPolicy.regionFromLocale("en_GB"))
    assertNull(StartupPolicy.regionFromLocale("en"))
    assertNull(StartupPolicy.regionFromLocale(null))
    assertNull(StartupPolicy.regionFromLocale(""))
  }

  // --- what the provider actually decides ----------------------------------

  @Test
  fun `a stored opt-out disables collection before the first session`() {
    val store = prefs(StartupPolicy.KEY_DECISION to "denied", StartupPolicy.KEY_REGION to "PK")
    assertFalse(StartupPolicy.decide(store, "en-PK"))
  }

  @Test
  fun `a stored opt-in enables collection`() {
    val store = prefs(StartupPolicy.KEY_DECISION to "granted", StartupPolicy.KEY_REGION to "DE")
    assertTrue(StartupPolicy.decide(store, "de-DE"))
  }

  @Test
  fun `with no stored decision the persisted region wins over the locale`() {
    // Region written by a previous launch; the locale has since changed.
    val store = prefs(StartupPolicy.KEY_REGION to "DE")
    assertFalse(StartupPolicy.decide(store, "en-PK"))
  }

  @Test
  fun `with nothing stored the device locale decides`() {
    val store = prefs()
    assertTrue(StartupPolicy.decide(store, "en-PK"))
    assertFalse(StartupPolicy.decide(store, "de-DE"))
  }

  @Test
  fun `the consent region set covers the EU 27, EEA, UK and Switzerland`() {
    val eu27 = listOf(
      "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR",
      "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK",
      "SI", "ES", "SE",
    )
    for (region in eu27 + listOf("IS", "LI", "NO", "GB", "UK", "CH")) {
      assertTrue("$region missing from OPT_IN_REGIONS", StartupPolicy.OPT_IN_REGIONS.contains(region))
    }
    assertEquals("unexpected extra region in OPT_IN_REGIONS", 44, StartupPolicy.OPT_IN_REGIONS.size)
  }

  @Test
  fun `every consent region is a known region`() {
    for (region in StartupPolicy.OPT_IN_REGIONS) {
      assertTrue("$region missing from KNOWN_REGIONS", StartupPolicy.KNOWN_REGIONS.contains(region))
    }
  }

  @Test
  fun `the known region list covers the permissive regions and excludes pseudo-regions`() {
    // AU was missing from a hand-typed list once; this keeps it honest.
    for (region in listOf("AU", "PK", "US", "IN", "BR", "JP", "NG", "KE", "MX", "ZA", "SG")) {
      assertTrue("$region missing from KNOWN_REGIONS", StartupPolicy.KNOWN_REGIONS.contains(region))
    }
    assertEquals("unexpected KNOWN_REGIONS size", 251, StartupPolicy.KNOWN_REGIONS.size)
    for (region in listOf("ZZ", "XX", "EU", "EZ", "UN", "AN", "BU", "ZR")) {
      assertFalse("$region must not be a known region", StartupPolicy.KNOWN_REGIONS.contains(region))
    }
  }
}
