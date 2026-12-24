package expo.modules.hwbanalytics

import android.content.Context
import android.content.SharedPreferences
import android.os.Bundle
import com.google.firebase.analytics.FirebaseAnalytics
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Minimal Firebase Analytics bridge.
 *
 * Collection is OFF at process start: the module manifest sets
 * `firebase_analytics_collection_enabled` to false. The JavaScript policy is the
 * only thing that can turn it on, and only after it has read the user's stored
 * decision and region. There is deliberately no native startup hook — a
 * ContentProvider cannot run user code before Firebase without creating the SDK
 * itself, and the call that creates the SDK is also the call that starts the
 * first session.
 *
 * Consequence: Firebase's reserved `first_open` is never recorded, and it is not
 * faked. `hwb_first_install` is the app's own event, logged once, only after
 * collection has been legitimately enabled, and only for a genuine fresh install
 * (see [InstallState]).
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

  /** Our own store for install bookkeeping. Never a Firebase-internal file. */
  private fun installPrefs(): SharedPreferences? {
    return try {
      val context: Context = appContext.reactContext ?: return null
      context.getSharedPreferences(InstallState.PREFS_NAME, Context.MODE_PRIVATE)
    } catch (e: Throwable) {
      null
    }
  }

  /**
   * Asks PackageManager whether this is a first installation. Evaluated once and
   * cached, so a later update cannot turn an old install into a "new" one and a
   * fresh install cannot be lost by updating before consent.
   *
   * Any failure is "not fresh": losing an install event is recoverable,
   * inventing one is not.
   */
  private fun detectedFresh(): Boolean {
    return try {
      val context: Context = appContext.reactContext ?: return false
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      InstallState.isFresh(info.firstInstallTime, info.lastUpdateTime)
    } catch (e: Throwable) {
      false
    }
  }

  override fun definition() = ModuleDefinition {
    Name("HwbAnalytics")

    Function("isAvailable") {
      analytics() != null
    }

    /**
     * True when this installation has never logged `hwb_first_install` and is a
     * genuine first install. False for every upgraded install, including every
     * Build 6 user.
     */
    Function("shouldRecordFirstInstall") {
      val store = installPrefs() ?: return@Function false
      try {
        val fresh = if (store.contains(InstallState.KEY_FRESH)) {
          store.getBoolean(InstallState.KEY_FRESH, false)
        } else {
          val detected = detectedFresh()
          store.edit().putBoolean(InstallState.KEY_FRESH, detected).commit()
          detected
        }
        val recorded = store.getBoolean(InstallState.KEY_RECORDED, false)
        InstallState.shouldRecord(fresh, recorded)
      } catch (e: Throwable) {
        false
      }
    }

    /**
     * Marks the install event as sent. `commit()`, not `apply()`: if the process
     * dies right after logging, the marker must still be on disk or the event
     * would be counted twice.
     */
    Function("markInstallRecorded") {
      val store = installPrefs() ?: return@Function false
      try {
        store.edit().putBoolean(InstallState.KEY_RECORDED, true).commit()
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
