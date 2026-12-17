#!/usr/bin/env node
/**
 * Exports the existing EAS Android production keystore.
 *
 * This is what `eas credentials → Download existing keystore` does, driven
 * through the same authenticated Expo GraphQL API so it can run without an
 * interactive menu. It never generates a key, never replaces one, and prints no
 * secret material — only the certificate fingerprint and byte size.
 *
 * Auth: the Expo session already stored by `eas login` (~/.expo/state.json).
 *
 * Usage:
 *   node scripts/codemagic/eas-keystore.mjs --out <protected dir> \
 *        [--app-id <eas project id>] [--expect-sha256 <AA:BB:...>]
 *
 * Writes:
 *   <out>/release.keystore   binary keystore
 *   <out>/signing.json       { keystorePassword, keyAlias, keyPassword, sha256, sha1 }
 *
 * Exits non-zero if the certificate does not match --expect-sha256.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_APP_ID = "6385b510-7894-4821-a38e-21a352e2ab8a";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : true;
}

const outDir = arg("out");
const appId = arg("app-id", DEFAULT_APP_ID);
const expect = arg("expect-sha256", process.env.EXPECTED_CERT_SHA256 || null);
if (!outDir) {
  console.error("usage: eas-keystore.mjs --out <dir> [--app-id <id>] [--expect-sha256 <fp>]");
  process.exit(2);
}

const statePath = path.join(os.homedir(), ".expo", "state.json");
if (!fs.existsSync(statePath)) {
  console.error("No Expo session found. Run `npx eas-cli login` first.");
  process.exit(2);
}
const session = JSON.parse(fs.readFileSync(statePath, "utf8"))?.auth?.sessionSecret;
if (!session) {
  console.error("Expo session has no sessionSecret. Run `npx eas-cli login` first.");
  process.exit(2);
}

async function gql(query, variables = {}) {
  const res = await fetch("https://api.expo.dev/graphql", {
    method: "POST",
    headers: { "expo-session": session, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors).slice(0, 600));
  return json.data;
}

const QUERY = `
query Keystore($appId: String!) {
  app {
    byId(appId: $appId) {
      id
      name
      slug
      androidAppCredentials {
        applicationIdentifier
        androidAppBuildCredentialsList {
          name
          isDefault
          androidKeystore {
            id
            type
            keystore
            keystorePassword
            keyAlias
            keyPassword
            sha256CertificateFingerprint
            sha1CertificateFingerprint
          }
        }
      }
    }
  }
}`;

const data = await gql(QUERY, { appId });
const app = data?.app?.byId;
if (!app) {
  console.error(`No EAS app for id ${appId}`);
  process.exit(1);
}

const credsList = Array.isArray(app.androidAppCredentials)
  ? app.androidAppCredentials
  : app.androidAppCredentials
  ? [app.androidAppCredentials]
  : [];
const creds = credsList.find((c) => c.applicationIdentifier === "com.humanwebbrowser.app") || credsList[0];
const buildCreds = (creds?.androidAppBuildCredentialsList || []).filter((c) => c?.androidKeystore);
const chosen = buildCreds.find((c) => c.isDefault) || buildCreds[0];
if (!chosen) {
  console.error("No Android keystore is stored on EAS for this app. Refusing to generate one.");
  process.exit(1);
}

const ks = chosen.androidKeystore;
if (!ks.keystore) {
  console.error("EAS returned an empty keystore payload.");
  process.exit(1);
}

// --- JKS certificate extraction, to verify independently of the API ---------
function certFromJks(buf) {
  if (buf.readUInt32BE(0) !== 0xfeedfeed) return null;
  let o = 4 + 4; // magic + version
  const count = buf.readUInt32BE(o);
  o += 4;
  for (let i = 0; i < count; i++) {
    const tag = buf.readUInt32BE(o);
    o += 4;
    const aliasLen = buf.readUInt16BE(o);
    o += 2 + aliasLen;
    o += 8; // timestamp
    if (tag === 1) {
      const keyLen = buf.readUInt32BE(o);
      o += 4 + keyLen;
    }
    const certCount = buf.readUInt32BE(o);
    o += 4;
    let first = null;
    for (let c = 0; c < certCount; c++) {
      const typeLen = buf.readUInt16BE(o);
      o += 2 + typeLen;
      const certLen = buf.readUInt32BE(o);
      o += 4;
      if (!first) first = buf.subarray(o, o + certLen);
      o += certLen;
    }
    if (tag === 1 && first) return first;
  }
  return null;
}

const binary = Buffer.from(ks.keystore, "base64");
fs.mkdirSync(outDir, { recursive: true });
const keystorePath = path.join(outDir, "release.keystore");
fs.writeFileSync(keystorePath, binary);
fs.chmodSync(keystorePath, 0o600);

const der = certFromJks(binary);
let localSha256 = null;
let localSha1 = null;
if (der) {
  localSha256 = crypto.createHash("sha256").update(der).digest("hex").toUpperCase();
  localSha1 = crypto.createHash("sha1").update(der).digest("hex").toUpperCase();
}
const colon = (hex) => (hex ? hex.match(/.{2}/g).join(":") : null);

fs.writeFileSync(
  path.join(outDir, "signing.json"),
  JSON.stringify(
    {
      appId,
      keystorePath,
      keystorePassword: ks.keystorePassword,
      keyAlias: ks.keyAlias,
      keyPassword: ks.keyPassword,
      sha256: colon(localSha256 || ks.sha256CertificateFingerprint),
      sha1: colon(localSha1 || ks.sha1CertificateFingerprint),
    },
    null,
    2
  ),
  { mode: 0o600 }
);

console.log(`eas app            : ${app.name} (${app.slug})`);
console.log(`applicationId      : ${creds.applicationIdentifier}`);
console.log(`credential name    : ${chosen.name}${chosen.isDefault ? " (default)" : ""}`);
console.log(`keystore type      : ${ks.type}`);
console.log(`keystore bytes     : ${binary.length}`);
console.log(`alias present      : ${Boolean(ks.keyAlias)}`);
console.log(`password present   : ${Boolean(ks.keystorePassword)}`);
console.log(`key password       : ${Boolean(ks.keyPassword)}`);
console.log(`cert from JKS      : ${der ? "parsed" : "NOT PARSED (non-JKS?)"}`);
console.log(`sha256 (local)     : ${colon(localSha256)}`);
console.log(`sha256 (EAS)       : ${ks.sha256CertificateFingerprint}`);
console.log(`sha256 (normalised): ${colon(localSha256 || ks.sha256CertificateFingerprint)}`);
console.log(`written            : ${keystorePath} + signing.json`);

if (expect) {
  const normalise = (v) => String(v || "").toUpperCase().replace(/[^0-9A-F]/g, "");
  const actual = colon(localSha256 || ks.sha256CertificateFingerprint);
  if (normalise(actual) !== normalise(expect)) {
    console.error("\nFINGERPRINT MISMATCH — stopping. This is not the key that signed the known-good APK.");
    process.exit(1);
  }
  console.log("fingerprint matches the expected value.");
}
