package expo.modules.humanbridgeclient.trust

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * A small persistent store of trusted PC devices, keyed by their long-term
 * fingerprint (SHA-256 of the PC's SPKI). This lets a later reconnection
 * recognise the same PC without re-pairing.
 *
 * Privacy: only the PC hostname and fingerprint are stored. The pairing session
 * id, credential, nonces, signatures and private keys are never persisted.
 */
class TrustedDeviceStore(context: Context, prefsName: String = "human_bridge_trusted") {

  data class Entry(val fingerprintHex: String, val host: String, val lastSeen: Long)

  private val prefs: SharedPreferences =
    context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)

  @Synchronized
  fun all(): List<Entry> {
    val raw = prefs.getString(KEY_DEVICES, null) ?: return emptyList()
    return try {
      val arr = JSONArray(raw)
      (0 until arr.length()).mapNotNull { i ->
        val o = arr.optJSONObject(i) ?: return@mapNotNull null
        Entry(
          fingerprintHex = o.optString("fp"),
          host = o.optString("host"),
          lastSeen = o.optLong("lastSeen", 0L),
        )
      }
    } catch (e: Exception) {
      emptyList()
    }
  }

  /** Upserts a device, refreshing its last-seen time. */
  @Synchronized
  fun upsert(fingerprintHex: String, host: String, nowEpochMs: Long) {
    val existing = all().filter { it.fingerprintHex != fingerprintHex }
    val updated = existing + Entry(fingerprintHex, host, nowEpochMs)
    write(updated)
  }

  @Synchronized
  fun remove(fingerprintHex: String): Boolean {
    val before = all()
    val after = before.filter { it.fingerprintHex != fingerprintHex }
    if (after.size == before.size) return false
    write(after)
    return true
  }

  private fun write(entries: List<Entry>) {
    val arr = JSONArray()
    for (e in entries) {
      arr.put(JSONObject().apply {
        put("fp", e.fingerprintHex)
        put("host", e.host)
        put("lastSeen", e.lastSeen)
      })
    }
    prefs.edit().putString(KEY_DEVICES, arr.toString()).apply()
  }

  companion object {
    private const val KEY_DEVICES = "devices"
  }
}
