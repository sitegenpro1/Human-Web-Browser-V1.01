/**
 * Strips permissions we never use from the FINAL merged Android manifest.
 *
 * Why not just filter at prebuild: `RECORD_AUDIO` is injected by a transitive
 * binary dependency (ML Kit barcode-scanning) during the GRADLE manifest merger,
 * which runs AFTER Expo prebuild. Deleting the node from the app manifest during
 * prebuild loses — the merger re-adds it from the library.
 *
 * The correct mechanism is `tools:node="remove"` on a <uses-permission>. The
 * manifest merger honours this directive and drops the permission even when a
 * library declares it. This is a security-positive reduction: Human Bridge uses
 * the camera ONLY to scan QR codes and never records audio, so the installed
 * permission set matches what the code actually does.
 */
const { withAndroidManifest } = require("expo/config-plugins");

const TOOLS_NS = "http://schemas.android.com/tools";
const PERMISSIONS_TO_REMOVE = ["android.permission.RECORD_AUDIO"];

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
