/**
 * Strips permissions we never use from the FINAL merged Android manifest.
 *
 * Why not just filter at prebuild: these are injected by transitive binary
 * dependencies during the GRADLE manifest merger, which runs AFTER Expo
 * prebuild. Deleting the node from the app manifest during prebuild loses —
 * the merger re-adds it from the library.
 *
 * The correct mechanism is `tools:node="remove"` on a <uses-permission>. The
 * manifest merger honours this directive and drops the permission even when a
 * library declares it. This is a security-positive reduction: the installed
 * permission set matches what the code actually does.
 *
 * - RECORD_AUDIO: injected by ML Kit barcode-scanning. HWB Link scans QR codes
 *   with the camera and never records audio.
 * - SYSTEM_ALERT_WINDOW: arrives from a library manifest. The app never draws
 *   over other apps; the permission is a known store-review flag.
 * - DUMP: signature-only, can never be granted to a normal app, and nothing in
 *   the app requests a dump. Pure noise in the manifest.
 */
const { withAndroidManifest } = require("expo/config-plugins");

const TOOLS_NS = "http://schemas.android.com/tools";
const PERMISSIONS_TO_REMOVE = [
  "android.permission.RECORD_AUDIO",
  "android.permission.SYSTEM_ALERT_WINDOW",
  "android.permission.DUMP",
  // Firebase Analytics pulls Play Services measurement, which declares the
  // advertising-ID permissions. This app never uses an advertising ID and the
  // privacy policy says so, so the permissions are removed outright. Collection
  // is additionally disabled by google_analytics_adid_collection_enabled=false
  // in the analytics module manifest.
  "com.google.android.gms.permission.AD_ID",
  "android.permission.ACCESS_ADSERVICES_ATTRIBUTION",
  "android.permission.ACCESS_ADSERVICES_AD_ID",
];

module.exports = function withStripUnusedPermissions(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;

    // The <manifest> root must declare the tools namespace for tools:node to work.
    if (!manifest.$) manifest.$ = {};
    if (!manifest.$["xmlns:tools"]) manifest.$["xmlns:tools"] = TOOLS_NS;

    const existing = Array.isArray(manifest["uses-permission"])
      ? manifest["uses-permission"]
      : [];

    // Drop any plain entries for the permissions we want gone, then add an
    // explicit tools:node="remove" directive for each. The directive is what the
    // Gradle merger uses to strip the permission from library manifests too.
    const kept = existing.filter(
      (perm) => !PERMISSIONS_TO_REMOVE.includes(perm.$?.["android:name"]),
    );

    for (const name of PERMISSIONS_TO_REMOVE) {
      kept.push({
        $: {
          "android:name": name,
          "tools:node": "remove",
        },
      });
    }

    manifest["uses-permission"] = kept;
    return config;
  });
};
