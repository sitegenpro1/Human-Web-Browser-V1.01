#!/usr/bin/env node
/**
 * Codemagic REST client for the HWB release pipeline.
 *
 * Auth: CODEMAGIC_API_TOKEN in the environment (Account settings → API token).
 * The token is never printed, never written to disk, and is redacted from any
 * error output.
 *
 * Usage:
 *   node scripts/codemagic/cm.mjs apps
 *   node scripts/codemagic/cm.mjs ensure-app --repo https://github.com/owner/repo
 *   node scripts/codemagic/cm.mjs build --app <appId> --workflow android-production --branch release/v1.0.0
 *   node scripts/codemagic/cm.mjs status --build <buildId> [--wait]
 *   node scripts/codemagic/cm.mjs logs --build <buildId>
 *   node scripts/codemagic/cm.mjs artifacts --build <buildId> --out <dir>
 *   node scripts/codemagic/cm.mjs verify --file <apk>
 *
 * Exit codes: 0 ok, 1 failure, 2 usage/config error, 3 build failed.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// The v3 REST API is served from codemagic.io; the legacy /apps endpoints live
// on api.codemagic.io. Mixing them up returns 404 for every v3 call, which is
// exactly what happened the first time this client was written.
const BASE_V3 = "https://codemagic.io";
const BASE_LEGACY = "https://api.codemagic.io";
const TOKEN = process.env.CODEMAGIC_API_TOKEN || "";
const REDACTIONS = [TOKEN].filter(Boolean);

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

function redact(text) {
  let out = String(text);
  for (const secret of REDACTIONS) out = out.split(secret).join("***");
  return out;
}

function requireToken() {
  if (!TOKEN) {
    fail(
      [
        "CODEMAGIC_API_TOKEN is not set.",
        "",
        "One-time step that cannot be automated: create the token in",
        "Codemagic → Account settings → API token, then export it:",
        "",
        "  $env:CODEMAGIC_API_TOKEN = '<token>'   # PowerShell, this session only",
        "",
        "Store it in a password manager. Do not commit it.",
      ].join("\n"),
      2
    );
  }
}

async function api(pathname, init = {}) {
  requireToken();
  const base = pathname.startsWith("/api/v3/") ? BASE_V3 : BASE_LEGACY;
  const res = await fetch(base + pathname, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-auth-token": TOKEN,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  const type = res.headers.get("content-type") || "";
  let body = null;
  if (text) {
    if (type.includes("json")) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    } else if (type.includes("html")) {
      // A 200 with HTML means the path hit the web app, not the API.
      throw new Error(`${pathname} returned HTML, not JSON — wrong API base for this path`);
    } else {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
  }
  if (!res.ok) {
    const detail = typeof body === "string" ? body : JSON.stringify(body);
    throw new Error(`${init.method || "GET"} ${pathname} -> ${res.status}: ${redact(detail).slice(0, 600)}`);
  }
  return body;
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : true;
}

function formatBytes(n) {
  if (!Number.isFinite(Number(n))) return "?";
  const bytes = Number(n);
  if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  if (bytes > 1024) return (bytes / 1024).toFixed(0) + " KB";
  return bytes + " B";
}

// --- shape helpers: the v3 API and the legacy API differ slightly ------------

function appList(body) {
  return body?.applications || body?.apps || [];
}

function appIdOf(app) {
  return app?._id || app?.id || app?.appId;
}

function buildRoot(body) {
  return body?.build || body?.data || body || {};
}

function buildIdOf(body) {
  const b = buildRoot(body);
  return b?._id || b?.id || b?.buildId || b?.build_id || body?.buildId || body?.build_id || body?.data?.id;
}

function artifactsOf(body) {
  const b = buildRoot(body);
  return b.artefacts || b.artifacts || [];
}

// --- commands ---------------------------------------------------------------

async function cmdApps() {
  const body = await api("/apps");
  const apps = appList(body);
  if (!apps.length) {
    console.log("No applications registered on this account.");
    return;
  }
  for (const app of apps) {
    console.log(`${appIdOf(app)}  ${app.appName || app.name || "(unnamed)"}`);
  }
}

async function cmdEnsureApp() {
  const repo = arg("repo", "https://github.com/sitegenpro1/Human-Web-Browser-V1.01");
  const sshKey = arg("ssh-key");

  const existing = await api("/apps").then(appList);

  const match = existing.find((a) => {
    const name = (a.appName || a.name || "").toLowerCase();
    const repoName = String(repo).split("/").pop().replace(/\.git$/, "").toLowerCase();
    return name === repoName || (a.repositoryUrl || "").includes(repoName);
  });

  if (match) {
    console.log(`App already registered: ${appIdOf(match)}  ${match.appName || match.name}`);
    return;
  }

  if (sshKey) {
    const data = fs.readFileSync(String(sshKey)).toString("base64");
    const body = await api("/apps/new", {
      method: "POST",
      body: JSON.stringify({
        repositoryUrl: repo,
        sshKey: { data, passphrase: arg("ssh-passphrase") || null },
      }),
    });
    console.log(`Registered private app: ${appIdOf(body.application || body)}`);
    return;
  }

  const body = await api("/apps", {
    method: "POST",
    body: JSON.stringify({ repositoryUrl: repo }),
  });
  console.log(`Registered app: ${appIdOf(body.application || body) || body?._id}`);
}

async function cmdBuild() {
  const appID = arg("app");
  const workflow = arg("workflow", "android-production");
  const branch = arg("branch");
  const tag = arg("tag");
  if (!appID) fail("--app <appId> is required (see: cm.mjs apps)", 2);
  if (!branch && !tag) fail("--branch <name> or --tag <name> is required", 2);

  const body = await api(`/api/v3/apps/${appID}/builds`, {
    method: "POST",
    body: JSON.stringify({
      workflow_id: workflow,
      ...(tag ? { tag } : { branch }),
      ...(arg("instance") ? { instance_type: arg("instance") } : {}),
    }),
  });
  const id = buildIdOf(body);
  if (!id) fail(`Build started but no build id in response: ${redact(JSON.stringify(body))}`);
  console.log(`Build started: ${id}`);
  console.log(`Watch: node scripts/codemagic/cm.mjs status --build ${id} --wait`);
}

async function cmdStatus() {
  const id = arg("build");
  if (!id) fail("--build <buildId> is required", 2);
  const wait = Boolean(arg("wait", false));
  const timeoutMs = Number(arg("timeout", "5400")) * 1000;
  const started = Date.now();
  const done = new Set(["finished", "failed", "canceled", "cancelled", "timed_out", "stopped"]);

  for (;;) {
    const body = await api(`/api/v3/builds/${id}`);
    const b = buildRoot(body);
    const status = String(b.status || b.buildStatus || "unknown").toLowerCase();
    console.log(`${new Date().toISOString()}  ${status}  ${b.workflowName || b.workflowId || ""}`);

    if (!wait) return;
    if (done.has(status)) {
      const ok = status === "finished";
      console.log(ok ? "Build finished successfully." : `Build ended: ${status}`);
      process.exit(ok ? 0 : 3);
    }
    if (Date.now() - started > timeoutMs) fail("Timed out waiting for the build.", 3);
    await new Promise((r) => setTimeout(r, 20000));
  }
}

async function cmdLogs() {
  const id = arg("build");
  if (!id) fail("--build <buildId> is required", 2);

  const body = await api(`/api/v3/builds/${id}/actions`);
  const actions = body?.actions || body?.buildActions || body?.data || [];
  if (!Array.isArray(actions) || !actions.length) {
    console.log("No actions reported yet. The build may not have started.");
    return;
  }
  const onlyFailed = Boolean(arg("failed", false));
  for (const action of actions) {
    if (onlyFailed && action.status !== "failed") continue;
    console.log(`\n=== ${action.name} [${action.status || "?"}] ===`);
    try {
      const log = await api(`/api/v3/builds/${id}/actions/${action.id}/log`);
      const text = log?.data?.text || log?.text || "";
      console.log(redact(text).slice(-8000) || "(empty)");
    } catch (e) {
      console.log("  (log unavailable: " + redact(e.message).slice(0, 120) + ")");
    }
  }
}

async function cmdArtifacts() {
  const id = arg("build");
  if (!id) fail("--build <buildId> is required", 2);
  const outDir = arg("out");

  const body = await api(`/api/v3/builds/${id}`);
  const artifacts = artifactsOf(body);
  if (!artifacts.length) {
    console.log("No artifacts yet.");
    return;
  }
  if (!outDir) {
    for (const a of artifacts) {
      const url = a.url || a.short_lived_download_url || a.download_url || "";
      console.log(`${a.name}\t${formatBytes(a.size)}\t${url}`);
    }
    return;
  }

  fs.mkdirSync(String(outDir), { recursive: true });
  for (const a of artifacts) {
    // The v3 payload names this `short_lived_download_url`; older responses used
    // `url`. Reading only `url` silently produced "Failed to parse URL from
    // undefined" on a successful build, so both are accepted.
    const url = a.url || a.short_lived_download_url || a.download_url;
    const name = path.basename(String(a.name || url));
    const target = path.join(String(outDir), name);
    if (!url) {
      console.error(`no download URL for ${name}`);
      continue;
    }
    const res = await fetch(url);
    if (!res.ok) {
      console.error(`download failed ${res.status}: ${name}`);
      continue;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(target, buf);
    const sha = crypto.createHash("sha256").update(buf).digest("hex").toUpperCase();
    console.log(`${target}\t${formatBytes(buf.length)}\tSHA-256 ${sha}`);
  }
}

function cmdVerify() {
  const file = arg("file");
  if (!file) fail("--file <apk> is required", 2);
  const buf = fs.readFileSync(String(file));
  const sha = crypto.createHash("sha256").update(buf).digest("hex").toUpperCase();
  console.log(`file   : ${file}`);
  console.log(`bytes  : ${buf.length} (${(buf.length / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`sha256 : ${sha}`);

  const sidecar = path.join(path.dirname(String(file)), "verification.txt");
  if (fs.existsSync(sidecar)) {
    const info = Object.fromEntries(
      fs
        .readFileSync(sidecar, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.includes("="))
        .map((l) => {
          const i = l.indexOf("=");
          return [l.slice(0, i), l.slice(i + 1)];
        })
    );
    console.log(`package: ${info.package}  versionCode: ${info.versionCode}  versionName: ${info.versionName}`);
    console.log(`cert   : ${info.cert_sha256}`);
    if (info.apk_sha256 && info.apk_sha256 !== sha) {
      fail(`SHA-256 mismatch: verification.txt says ${info.apk_sha256}`);
    }
    console.log("SHA-256 matches verification.txt.");
  }
}

// --- dispatch ---------------------------------------------------------------

const command = process.argv[2];
const table = {
  apps: cmdApps,
  "ensure-app": cmdEnsureApp,
  build: cmdBuild,
  status: cmdStatus,
  logs: cmdLogs,
  artifacts: cmdArtifacts,
  verify: cmdVerify,
};

if (!command || !table[command]) {
  console.log("commands: " + Object.keys(table).join(", "));
  process.exit(command ? 2 : 0);
}

table[command]().catch((error) => fail(redact(error.message || error)));
