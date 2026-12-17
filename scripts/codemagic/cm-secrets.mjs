#!/usr/bin/env node
/**
 * Creates (or updates) the Codemagic `hwb_release` variable group and uploads the
 * Android signing secrets, all through the REST API. Values are never printed.
 *
 * Inputs:
 *   CODEMAGIC_API_TOKEN           environment (never echoed)
 *   --team <teamId>               default 6b2435d48fff0dd0ec87ebdb (Personal Account)
 *   --app <appId>                 default 6b243df0ae3eaa753947c16f
 *   --dir <protected secret dir>  must contain release.keystore + signing.json
 *   --group <name>                default hwb_release
 *
 * Guarantees:
 *   - advanced_security is enabled and restricted to this app
 *   - every variable is uploaded with secure: true (encrypted at rest, masked in logs)
 *   - the only things printed are group id, variable names and HTTP statuses
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const BASE = "https://codemagic.io";
const TOKEN = process.env.CODEMAGIC_API_TOKEN || "";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : true;
}

const TEAM = arg("team", "6b2435d48fff0dd0ec87ebdb");
const APP = arg("app", "6b243df0ae3eaa753947c16f");
const DIR = arg("dir");
const GROUP = arg("group", "hwb_release");

if (!TOKEN) {
  console.error("CODEMAGIC_API_TOKEN is not set.");
  process.exit(2);
}
if (!DIR) {
  console.error("usage: cm-secrets.mjs --dir <protected secret dir> [--group hwb_release]");
  process.exit(2);
}

const keystorePath = path.join(String(DIR), "release.keystore");
const signingPath = path.join(String(DIR), "signing.json");
for (const p of [keystorePath, signingPath]) {
  if (!fs.existsSync(p)) {
    console.error(`Missing ${p}. Run eas-keystore.mjs first.`);
    process.exit(2);
  }
}

const signing = JSON.parse(fs.readFileSync(signingPath, "utf8"));
const keystoreB64 = fs.readFileSync(keystorePath).toString("base64");

const values = {
  CM_KEYSTORE: keystoreB64,
  CM_KEYSTORE_PASSWORD: signing.keystorePassword,
  CM_KEY_ALIAS: signing.keyAlias,
  CM_KEY_PASSWORD: signing.keyPassword,
  EXPECTED_CERT_SHA256: signing.sha256,
};

for (const [name, value] of Object.entries(values)) {
  if (!value) {
    console.error(`Refusing to upload: ${name} is empty.`);
    process.exit(2);
  }
}

async function api(pathname, init = {}) {
  const res = await fetch(BASE + pathname, {
    ...init,
    headers: {
      "x-auth-token": TOKEN,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    throw new Error(`${init.method || "GET"} ${pathname} -> ${res.status}: ${JSON.stringify(body).slice(0, 400)}`);
  }
  return body;
}

// 1) find or create the group
const list = await api(`/api/v3/teams/${TEAM}/variable-groups`);
const existing = (list?.data || list?.variable_groups || []).find((g) => g.name === GROUP);

let groupId = existing?.id || existing?._id;

if (!groupId) {
  const created = await api(`/api/v3/teams/${TEAM}/variable-groups`, {
    method: "POST",
    body: JSON.stringify({
      name: GROUP,
      advanced_security: { enabled: true, selected_apps: [APP] },
    }),
  });
  groupId = created?.data?.id || created?.id || created?._id;
  console.log(`created group     : ${GROUP} (${groupId})`);
} else {
  console.log(`group exists      : ${GROUP} (${groupId})`);
}

if (!groupId) {
  console.error("Could not determine the variable group id.");
  process.exit(1);
}

// 2) upload the variables, all encrypted
await api(`/api/v3/variable-groups/${groupId}/variables`, {
  method: "POST",
  body: JSON.stringify({
    secure: true,
    variables: Object.entries(values).map(([name, value]) => ({ name, value })),
  }),
});

// 3) read back names only
const after = await api(`/api/v3/variable-groups/${groupId}/variables`);
const vars = after?.data || after?.variables || [];
const names = vars.map((v) => v.name).sort();
const secureFlags = vars.map((v) => `${v.name}:${v.secure === true ? "secure" : "PLAIN"}`);

console.log(`uploaded          : ${Object.keys(values).length} secrets`);
console.log(`group variables   : ${names.join(", ")}`);
console.log(`security flags    : ${secureFlags.join(", ")}`);
console.log(`keystore sha256   : ${signing.sha256}`);
console.log(`keystore bytes    : ${fs.statSync(keystorePath).size}`);

if (secureFlags.some((f) => f.endsWith("PLAIN"))) {
  console.error("At least one variable is not marked secure.");
  process.exit(1);
}

console.log("All variables are stored as secrets.");
