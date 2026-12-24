package expo.modules.hwbanalytics

/**
 * The single place that decides what may leave the device.
 *
 * The JavaScript layer applies the same rules (lib/analytics.ts). Duplicating
 * them here is deliberate: a bug or a compromised caller on the JS side must not
 * be able to push a URL, a search term, a filename, a path or an email address
 * into Firebase.
 *
 * Rules:
 *  - Event names are an explicit allowlist.
 *  - Each event has an explicit parameter allowlist; unknown keys are dropped
 *    rather than forwarded.
 *  - Values are primitives only (String, Boolean, integer). No nested objects,
 *    no arrays, nothing that could smuggle a blob.
 *  - String values must be a short token: [a-z0-9_+<>-], 1..40 chars. That
 *    excludes dots, slashes, colons, spaces and '@', which in practice blocks
 *    domains, URLs, file paths, file names, IP addresses and email addresses.
 */
object AnalyticsPolicy {

  const val MAX_STRING = 40

  private val TOKEN = Regex("^[A-Za-z0-9_+<>-]{1,$MAX_STRING}$")

  /** event name -> allowed parameter names */
  private val EVENTS: Map<String, Set<String>> = mapOf(
    "browser_search" to setOf("engine"),
    "ai_block_hidden" to emptySet(),
    "hwb_link_paired" to emptySet(),
    "hwb_link_pair_failed" to setOf("reason"),
    "hwb_link_transfer" to setOf("direction", "result", "size_bucket", "mime_group"),
    "feature_used" to setOf("feature"),
    "error_shown" to setOf("area", "kind"),
    // The app's own install event. first_open is reserved and stays absent: it
    // may only be written by Firebase, inside an enabled first session.
    "hwb_first_install" to emptySet(),
  )

  /** parameter name -> allowed values, when the value must be one of a fixed set */
  private val ENUMS: Map<String, Set<String>> = mapOf(
    "engine" to setOf("google_web", "duckduckgo", "brave"),
    "reason" to setOf("invalid_qr", "expired", "denied", "timeout", "network", "unknown"),
    "direction" to setOf("in", "out"),
    "result" to setOf("ok", "failed", "cancelled"),
    "size_bucket" to setOf("lt_1mb", "mb_1_10", "mb_10_100", "gte_100mb"),
    "mime_group" to setOf("image", "video", "audio", "document", "archive", "apk", "other"),
    "feature" to setOf(
      "tabs", "bookmarks", "history", "vault", "firewall", "scanner",
      "downloads", "research", "hwb_link", "settings", "privacy",
    ),
    "area" to setOf("browser", "hwb_link", "downloads", "vault", "settings", "startup"),
    "kind" to setOf("network", "timeout", "permission", "parse", "crypto", "storage", "unknown"),
  )

  data class Clean(val name: String, val params: Map<String, Any>)

  fun sanitize(name: String, raw: Map<String, Any?>): Clean? {
    val allowed = EVENTS[name] ?: return null
    val clean = LinkedHashMap<String, Any>()

    for ((key, value) in raw) {
      if (key !in allowed) continue
      when (value) {
        null -> continue
        is Boolean -> clean[key] = value
        is Int -> clean[key] = value.toLong()
        is Long -> clean[key] = value
        is String -> {
          if (!TOKEN.matches(value)) continue
          val expected = ENUMS[key]
          if (expected != null && value !in expected) continue
          clean[key] = value
        }
        else -> continue
      }
    }

    return Clean(name, clean)
  }
}
