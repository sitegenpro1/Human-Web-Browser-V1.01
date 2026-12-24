package expo.modules.hwbanalytics

/**
 * "Is this a brand-new installation?" — the only question the custom
 * `hwb_first_install` event needs answered.
 *
 * Why a custom event at all: `first_open` is reserved. Only Firebase may write
 * it, and only inside the first session, which on this app always starts
 * disabled (firebase_analytics_collection_enabled=false). Faking it is not an
 * option, so the app records its own explicitly named event instead.
 *
 * How "new" is decided: at install time PackageManager sets firstInstallTime and
 * lastUpdateTime to the same value, and only lastUpdateTime moves on a later
 * update. So an updated app — which is every Build 6 user moving to this build —
 * can never be mistaken for a fresh install, and a genuine reinstall (uninstall
 * then install) correctly counts as one.
 *
 * The answer is evaluated once and persisted, so it survives updates: a fresh
 * install in a consent region that consents weeks later still counts as the same
 * installation, and it is still recorded at most once.
 *
 * Pure: no Android imports, so it runs on a plain JVM.
 */
object InstallState {

  /** Our own store. Never a Firebase-internal preference file. */
  const val PREFS_NAME = "hwb_analytics_install_v1"

  /** "fresh" — evaluated once, at the first launch that asked. */
  const val KEY_FRESH = "fresh"

  /** "recorded" — hwb_first_install has been logged for this installation. */
  const val KEY_RECORDED = "recorded"

  /**
   * True only for a first installation.
   *
   * A zero or negative timestamp means "unknown", which is treated as NOT fresh:
   * a missing install event is recoverable, a false "new install" is not.
   */
  fun isFresh(firstInstallTime: Long, lastUpdateTime: Long): Boolean {
    return firstInstallTime > 0 && firstInstallTime == lastUpdateTime
  }

  /** At most once, and only for a fresh install. */
  fun shouldRecord(fresh: Boolean, alreadyRecorded: Boolean): Boolean {
    return fresh && !alreadyRecorded
  }
}
