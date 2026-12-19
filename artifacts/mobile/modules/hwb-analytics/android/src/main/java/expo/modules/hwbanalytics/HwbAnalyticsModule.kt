package expo.modules.hwbanalytics

import android.content.Context
import android.os.Bundle
import com.google.firebase.analytics.FirebaseAnalytics
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Minimal Firebase Analytics bridge.
 *
 * Collection starts disabled (see this module's AndroidManifest meta-data) so
 * that nothing is ever collected before the JavaScript layer has resolved the
 * consent policy. The JS layer then calls setEnabled(true) where the policy
 * allows collection, or leaves it off where prior consent is required.
 * Every failure path is swallowed: analytics is never allowed to crash
 * or block the app, and a missing google-services.json simply means the SDK is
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

  override fun definition() = ModuleDefinition {
    Name("HwbAnalytics")

    Function("isAvailable") {
      analytics() != null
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
