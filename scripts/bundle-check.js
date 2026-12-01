/**
 * Metro bundle validity check (offline).
 *
 * Builds the real Expo Router entry bundle for a platform with the project's
 * own Metro config. This is the same resolution and transform work Metro does
 * when Expo Go loads the app, so it proves the new bridge-lab route and its
 * imports resolve without breaking the existing route table.
 *
 * Expo CLI normally injects the `@/*` tsconfig-paths resolver at server start;
 * this script adds the same one directly so an offline build behaves the same.
 *
 * Run: node scripts/bundle-check.js [--platform android|ios|web]
 */
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(HERE, "..", "artifacts", "mobile");
const mobileRequire = createRequire(path.join(MOBILE, "package.json"));

const argv = process.argv.slice(2);
const platformIdx = argv.indexOf("--platform");
const platform = platformIdx !== -1 ? argv[platformIdx + 1] : "android";

process.chdir(MOBILE);

const expoMetroConfig = mobileRequire("expo/metro-config");
const metro = mobileRequire("metro");

const OUT_DIR = path.join(MOBILE, ".expo-bundle-check");
fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const config = expoMetroConfig.getDefaultConfig(MOBILE);
config.cacheStores = [];
config.maxWorkers = 2;

// Mirror Expo CLI's tsconfig `@/*` -> projectRoot/* resolver.
const previousResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platformName) => {
  if (moduleName.startsWith("@/")) {
    const absolute = path.join(MOBILE, moduleName.slice(2));
    const resolved = context.resolveRequest(context, absolute, platformName);
    if (resolved) return resolved;
  }
  if (previousResolveRequest) {
    return previousResolveRequest(context, moduleName, platformName);
  }
  return context.resolveRequest(context, moduleName, platformName);
};

console.log("platform : " + platform);
console.log("root     : " + MOBILE);

const entry = path.join(MOBILE, "node_modules", "expo-router", "entry.js");
console.log("entry    : " + entry);

const result = await metro.runBuild(config, {
  entry,
  platform,
  dev: true,
  minify: false,
  out: path.join(OUT_DIR, "index.bundle"),
});

const outPath = fs.existsSync(path.join(OUT_DIR, "index.bundle.js"))
  ? path.join(OUT_DIR, "index.bundle.js")
  : path.join(OUT_DIR, "index.bundle");
const bytes = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0;
const source = bytes ? fs.readFileSync(outPath, "utf8") : "";

const checks = [
  ["bundle produced", bytes > 500_000],
  ["bridge-lab route registered", source.includes("bridge-lab")],
  ["probe document embedded", source.includes("HUMAN_BRIDGE_TEST")],
  ["probe engine present", source.includes("runHumanBridgeProbe")],
  ["react-native-webview resolved", source.includes("RNCWebView")],
  ["protected browser engine still bundled", source.includes("PRIVATE_SESSION")],
  ["AI blocking still bundled", source.includes("AI-LOCK") || source.includes("blockedDomains")],
  ["home screen still bundled", source.includes("openInNewTab") || source.includes("addressBar")],
];

let failed = 0;
for (const [label, ok] of checks) {
  if (!ok) failed += 1;
  console.log((ok ? "PASS  " : "FAIL  ") + label);
}

console.log("");
console.log("bundle   : " + (bytes / 1024).toFixed(1) + " KB (" + bytes + " bytes)");
console.log("assets   : " + String(Array.isArray(result?.assets) ? result.assets.length : "n/a"));
console.log(failed === 0 ? "OK bundle valid" : "FAILED " + String(failed) + " check(s)");
if (failed > 0) process.exitCode = 1;
