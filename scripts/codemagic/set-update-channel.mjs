#!/usr/bin/env node
/**
 * Stamps the expo-updates channel into a generated AndroidManifest.xml.
 *
 * Why this is a build step and not a config plugin: expo prebuild rewrites
 * android/app/src/main/AndroidManifest.xml after the plugin mods have run, so a
 * `<meta-data>` added by withAndroidManifest or by a dangerous mod is discarded.
 * Editing the file after prebuild is the only reliable point.
 *
 * expo-updates reads its channel from requestHeaders, which the runtime takes
 * from this meta-data. Without it the app reports `Updates.channel === null` and
 * OTA requests never match a branch.
 *
 * Usage: node set-update-channel.mjs <AndroidManifest.xml> <channel>
 */
import fs from "node:fs";

const [, , manifestPath, channelArg] = process.argv;
const channel = channelArg || process.env.EXPO_UPDATES_CHANNEL || "production";
const KEY = "expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY";

if (!manifestPath) {
  console.error("usage: set-update-channel.mjs <AndroidManifest.xml> [channel]");
  process.exit(2);
}
if (!fs.existsSync(manifestPath)) {
  console.error(`manifest not found: ${manifestPath}`);
  process.exit(1);
}

let xml = fs.readFileSync(manifestPath, "utf8");
const value = JSON.stringify({ "expo-channel-name": channel }).replace(/"/g, "&quot;");
const tag = `<meta-data android:name="${KEY}" android:value="${value}"/>`;

// Match the existing entry however it was formatted (single or multi-line).
const existing = new RegExp(
  `<meta-data\\s+[^>]*android:name="${KEY.replace(/\./g, "\\.")}"[^>]*?/>`,
  "s"
);

if (existing.test(xml)) {
  xml = xml.replace(existing, tag);
} else {
  if (!/<application\b[^>]*>/.test(xml)) {
    console.error("no <application> element in the manifest");
    process.exit(1);
  }
  xml = xml.replace(/(<application\b[^>]*>)/, `$1\n    ${tag}`);
}

fs.writeFileSync(manifestPath, xml);

const back = fs.readFileSync(manifestPath, "utf8");
if (!back.includes(KEY) || !back.includes("expo-channel-name")) {
  console.error("manifest patch did not stick");
  process.exit(1);
}

console.log(`update channel set: ${channel}`);
