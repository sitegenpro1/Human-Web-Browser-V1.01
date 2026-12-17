#!/usr/bin/env node
/**
 * Injects the release signing config into the Expo-generated
 * android/app/build.gradle at build time.
 *
 * Why: `expo prebuild` regenerates android/ from a template whose release build
 * type is signed with the DEBUG keystore. That is fine for local development and
 * unacceptable for release. This script is idempotent and only edits the
 * generated file on the CI machine — nothing is committed.
 *
 * Usage:
 *   node patch-android-signing.mjs <build.gradle> [absolute keystore path]
 *
 * The keystore path is written as an absolute literal (the generated android/
 * tree never leaves the build machine). Passwords are NOT written: Gradle reads
 * them from the environment at configuration time.
 *
 *   CM_KEYSTORE_PASSWORD
 *   CM_KEY_ALIAS
 *   CM_KEY_PASSWORD
 */
import fs from "node:fs";

const path = process.argv[2];
const keystoreArg = process.argv[3] || process.env.CM_KEYSTORE_PATH || "release.keystore";
if (!path) {
  console.error("usage: patch-android-signing.mjs <path/to/android/app/build.gradle> [keystore path]");
  process.exit(2);
}

const keystorePath = keystoreArg.replace(/\\/g, "/");
let gradle = fs.readFileSync(path, "utf8");
const original = gradle;

const RELEASE_BLOCK = `
        release {
            // CI-only. Keystore path is absolute on the build machine; passwords
            // come from the environment and are never written to this file.
            storeFile file("${keystorePath}")
            storePassword System.getenv("CM_KEYSTORE_PASSWORD")
            keyAlias System.getenv("CM_KEY_ALIAS")
            keyPassword System.getenv("CM_KEY_PASSWORD")
        }`;

// 1) Add a `release` signing config next to the generated `debug` one.
// Detect our own marker rather than a `release {` anywhere in the file: the
// buildTypes block also contains one, and a loose test would skip the insert.
if (!gradle.includes("CM_KEYSTORE_PASSWORD")) {
  const anchor = /signingConfigs\s*\{/;
  if (!anchor.test(gradle)) {
    console.error("Could not find signingConfigs block in build.gradle");
    process.exit(1);
  }
  gradle = gradle.replace(anchor, (match) => match + RELEASE_BLOCK);
}

// 2) Point the release build type at it instead of the debug config.
// Only the occurrence inside `release { ... }` is touched.
const releaseType = /(buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/;
if (!releaseType.test(gradle)) {
  if (/buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?signingConfig\s+signingConfigs\.release/.test(gradle)) {
    // already applied
  } else {
    console.error("Could not find the release buildType signingConfig line");
    process.exit(1);
  }
} else {
  gradle = gradle.replace(releaseType, "$1signingConfig signingConfigs.release");
}

if (gradle === original) {
  console.log("Signing config already applied; nothing to do.");
} else {
  fs.writeFileSync(path, gradle);
  console.log("Release signing config applied to " + path);
}

// Fail loudly if the release build type still points at debug.
const stillDebug = /buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?signingConfig\s+signingConfigs\.debug/.test(gradle);
if (stillDebug) {
  console.error("Release build type still uses the debug keystore. Refusing to continue.");
  process.exit(1);
}
