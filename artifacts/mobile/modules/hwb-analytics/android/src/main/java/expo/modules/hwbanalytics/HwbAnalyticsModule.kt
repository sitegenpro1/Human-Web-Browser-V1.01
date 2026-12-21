package expo.modules.hwbanalytics

import android.content.Context
import android.os.Bundle
import com.google.firebase.analytics.FirebaseAnalytics
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Minimal Firebase Analytics bridge.
 *
 * The consent policy is applied twice, on purpose:
 *
 *   1. AnalyticsStartupProvider -> StartupPolicy.apply(), before Firebase
 *      initialises, so the very first session is created in the correct state
 *      and `first_open` is either recorded (policy allows) or never created
 *      (consent region / unknown region / opted out).
 *
 *   2. This module -> recordDecision() + setEnabled(), for decisions the user
 *      makes at runtime. recordDecision() persists the decision and region where
 *      the startup provider reads them on the next launch; setEnabled() applies
 *      it to the live SDK immediately.
 *
 * Every failure path is swallowed: analytics is never allowed to crash or block
 * the app, and a missing google-services.json simply means the SDK is
 * unavailable.
 */
class HwbAnalyticsModule : Module() {

  private fun analytics(): FirebaseAnalytics? {
    return try {
      val context: Context = appContext.reactContext ?: return null
      FirebaseAnalytics.getInstance(context)
    } catch (e: Throwable) {
      null
    }
  }

  private fun prefs(): android.content.SharedPreferences? {
    return try {
      val context: Context = appContext.reactContext ?: return null
      context.getSharedPreferences(StartupPolicy.PREFS_NAME, Context.MODE_PRIVATE)
    } catch (e: Throwable) {
      null
    }
  }

  override fun definition() = ModuleDefinition {
    Name("HwbAnalytics")

    Function("isAvailable") {
      analytics() != null
    }

    /**
     * Persists the user's explicit decision and the resolved region so the
     * startup provider can honour them before Firebase's next first session.
     * `null` clears both (no decision).
     */
    Function("recordDecision") { decision: String?, region: String? ->
      val store = prefs() ?: return@Function false
      try {
        store.edit().apply {
          if (decision == "granted" || decision == "denied") {
            putString(StartupPolicy.KEY_DECISION, decision)
          } else {
            remove(StartupPolicy.KEY_DECISION)
          }
          if (region != null && region.length == 2) {
            putString(StartupPolicy.KEY_REGION, region.uppercase())
          } else {
            remove(StartupPolicy.KEY_REGION)
          }
        }.apply()
        true
      } catch (e: Throwable) {
        false
      }
    }

    Function("setEnabled") { enabled: Boolean ->
      val firebase = analytics() ?: return@Function false
      try {
        firebase.setAnalyticsCollectionEnabled(enabled)
        // Opting out must also discard anything already queued on the device.
        if (!enabled) firebase.resetAnalyticsData()
        true
      } catch (e: Throwable) {
        false
      }
    }

    Function("logEvent") { name: String, params: Map<String, Any?> ->
      val firebase = analytics() ?: return@Function false
      val clean = AnalyticsPolicy.sanitize(name, params) ?: return@Function false

      val bundle = Bundle()
      for ((key, value) in clean.params) {
        when (value) {
          is String -> bundle.putString(key, value)
          is Long -> bundle.putLong(key, value)
          is Boolean -> bundle.putBoolean(key, value)
        }
      }

      try {
        firebase.logEvent(clean.name, bundle)
        true
      } catch (e: Throwable) {
        false
      }
    }
  }
}
