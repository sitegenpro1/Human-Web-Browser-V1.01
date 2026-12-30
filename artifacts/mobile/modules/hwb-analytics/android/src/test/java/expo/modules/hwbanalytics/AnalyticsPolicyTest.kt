package expo.modules.hwbanalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Native-side allowlist tests.
 *
 * These are the last line of defence: even if the JavaScript layer is buggy or
 * compromised, nothing outside AnalyticsPolicy may reach Firebase. The JS mirror
 * (lib/analyticsPolicy.ts) is held to the same table by
 * lib/__tests__/analyticsAllowlistSync.test.mjs, so a change to one side without
 * the other fails the build.
 *
 * Run: ./gradlew :hwb-analytics:testDebugUnitTest
 */
class AnalyticsPolicyTest {

  private fun clean(name: String, vararg params: Pair<String, Any?>): AnalyticsPolicy.Clean? =
    AnalyticsPolicy.sanitize(name, mapOf(*params))

  // --- events the Build 5 native allowlist silently dropped -------------------

  @Test
  fun `feature_used is allowed and keeps an allowlisted feature`() {
    val result = clean("feature_used", "feature" to "tabs")
    assertNotNull("feature_used must be accepted by the native allowlist", result)
    assertEquals("feature_used", result!!.name)
    assertEquals(mapOf<String, Any>("feature" to "tabs"), result.params)
  }

  @Test
  fun `every declared feature value survives sanitising`() {
    val features = listOf(
      "tabs", "bookmarks", "history", "vault", "firewall", "scanner",
      "downloads", "research", "hwb_link", "settings", "privacy",
    )
    for (feature in features) {
      val result = clean("feature_used", "feature" to feature)
      assertEquals("feature=$feature should be kept", mapOf<String, Any>("feature" to feature), result!!.params)
    }
  }

  @Test
  fun `feature_used rejects a feature outside the enum`() {
    assertEquals(emptyMap<String, Any>(), clean("feature_used", "feature" to "screenshots")!!.params)
  }

  @Test
  fun `error_shown is allowed and keeps area plus kind`() {
    val result = clean("error_shown", "area" to "browser", "kind" to "network")
    assertNotNull("error_shown must be accepted by the native allowlist", result)
    assertEquals(mapOf<String, Any>("area" to "browser", "kind" to "network"), result!!.params)
  }

  @Test
  fun `every declared area and kind value survives sanitising`() {
    val areas = listOf("browser", "hwb_link", "downloads", "vault", "settings", "startup")
    val kinds = listOf("network", "timeout", "permission", "parse", "crypto", "storage", "unknown")
    for (area in areas) {
      assertEquals(mapOf<String, Any>("area" to area), clean("error_shown", "area" to area)!!.params)
    }
    for (kind in kinds) {
      assertEquals(mapOf<String, Any>("kind" to kind), clean("error_shown", "kind" to kind)!!.params)
    }
  }

  @Test
  fun `error_shown rejects values outside the enums`() {
    assertEquals(emptyMap<String, Any>(), clean("error_shown", "area" to "checkout")!!.params)
    assertEquals(emptyMap<String, Any>(), clean("error_shown", "kind" to "exception")!!.params)
  }

  // --- the allowlist itself --------------------------------------------------

  @Test
  fun `unknown events are rejected outright`() {
    assertNull(AnalyticsPolicy.sanitize("page_view", mapOf("url" to "https://example.com")))
    assertNull(AnalyticsPolicy.sanitize("onboarding_complete", emptyMap()))
    assertNull(AnalyticsPolicy.sanitize("", emptyMap()))
  }

  @Test
  fun `parameters not allowed for the event are dropped`() {
    // hwb_link_paired declares no parameters at all.
    val result = clean("hwb_link_paired", "mime_group" to "image", "feature" to "tabs")
    assertEquals(emptyMap<String, Any>(), result!!.params)
  }

  @Test
  fun `parameters belonging to a different event are dropped`() {
    val result = clean("feature_used", "feature" to "tabs", "engine" to "brave")
    assertEquals(mapOf<String, Any>("feature" to "tabs"), result!!.params)
  }

  // --- value safety ----------------------------------------------------------

  @Test
  fun `URLs paths filenames emails and IPs are rejected`() {
    val bad = listOf(
      "https://example.com/a",
      "example.com",
      "/sdcard/Download/report.pdf",
      "C:\\Users\\me\\file.txt",
      "report.pdf",
      "someone@example.com",
      "192.168.1.10",
      "hello world",
      "a".repeat(AnalyticsPolicy.MAX_STRING + 1),
    )
    for (value in bad) {
      assertEquals(
        "should reject ${'$'}value",
        emptyMap<String, Any>(),
        clean("browser_search", "engine" to value)!!.params,
      )
    }
  }

  @Test
  fun `the string limit matches the JavaScript policy`() {
    // lib/analyticsPolicy.ts pins the same bound in its TOKEN regex.
    assertEquals(40, AnalyticsPolicy.MAX_STRING)
    assertEquals(
      "a 40-character token is well-formed but is not an allowlisted feature value",
      emptyMap<String, Any>(),
      clean("feature_used", "feature" to "a".repeat(AnalyticsPolicy.MAX_STRING))!!.params,
    )
  }

  @Test
  fun `objects arrays and nulls are never forwarded`() {
    val result = clean(
      "feature_used",
      "feature" to listOf("tabs"),
      "other" to null,
      "engine" to mapOf("nested" to "https://example.com"),
    )
    assertEquals(emptyMap<String, Any>(), result!!.params)
  }

  @Test
  fun `numeric and boolean values are dropped when the event allows no parameters`() {
    // No current event allows a numeric parameter, so this pins the type filter
    // through an event that allows none: anything numeric must be dropped.
    val result = clean("ai_block_hidden", "x" to 1, "y" to true, "z" to 1.5)
    assertEquals(emptyMap<String, Any>(), result!!.params)
  }

  @Test
  fun `the whole table is reachable`() {
    // Every event the JS layer emits must sanitise to a non-null Clean here too,
    // or the native side would silently drop it again.
    val events = listOf(
      "browser_search" to mapOf<String, Any?>("engine" to "google_web"),
      "ai_block_hidden" to emptyMap<String, Any?>(),
      "hwb_link_paired" to emptyMap<String, Any?>(),
      "hwb_link_pair_failed" to mapOf<String, Any?>("reason" to "timeout"),
      "hwb_link_transfer" to mapOf<String, Any?>(
        "direction" to "in",
        "result" to "ok",
        "size_bucket" to "mb_1_10",
        "mime_group" to "document",
      ),
      "feature_used" to mapOf<String, Any?>("feature" to "downloads"),
      "error_shown" to mapOf<String, Any?>("area" to "startup", "kind" to "storage"),
      "hwb_first_install" to emptyMap<String, Any?>(),
    )
    for ((name, params) in events) {
      val result = AnalyticsPolicy.sanitize(name, params)
      assertNotNull("$name must not be dropped", result)
      assertTrue("$name lost its parameters", result!!.params.isNotEmpty() || params.isEmpty())
    }
  }

  // --- reserved events ------------------------------------------------------

  @Test
  fun `first_open cannot be faked with a custom event`() {
    // first_open is reserved and only Firebase itself may record it, in the
    // first session, when collection is enabled at that moment. The allowlist
    // must reject it so no code path can fabricate it.
    for (name in listOf("first_open", "first_visit", "session_start", "app_exception")) {
      assertNull("$name is reserved and must be rejected", AnalyticsPolicy.sanitize(name, mapOf()))
    }
  }

  @Test
  fun `the install event is allowed and carries nothing`() {
    // hwb_first_install replaces the impossible first_open. It must be accepted,
    // and it must never grow a parameter that could identify a device.
    val result = clean("hwb_first_install", "device_id" to "abc", "install_time" to "123")
    assertNotNull(result)
    assertEquals("hwb_first_install", result!!.name)
    assertEquals(emptyMap<String, Any>(), result.params)
  }
}
