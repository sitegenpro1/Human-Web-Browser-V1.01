/**
 * DESKTOP half of the Stage 0 proof.
 *
 * Serves components/bridge/WebRtcProbe.html over a loopback HTTP origin
 * (127.0.0.1 counts as a secure context, same as the future PWA), opens it in a
 * real Chromium browser (Chrome or Edge, headless by default) over the
 * DevTools protocol, waits for the probe to finish, and records the verdict.
 *
 * This proves the probe document and engine against a real WebRTC stack.
 * It says nothing about the Android WebView - that result can only come from a
 * phone.
 *
 * Run: node scripts/bridge-probe-desktop.js [--headed] [--browser=edge]
 * Out: artifacts/mobile/components/bridge/desktop-probe-result.json
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const BRIDGE_DIR = path.join(ROOT, "artifacts", "mobile", "components", "bridge");
const HTML_PATH = path.join(BRIDGE_DIR, "WebRtcProbe.html");
const TS_PATH = path.join(BRIDGE_DIR, "WebRtcProbeHtml.ts");
const OUT_PATH = path.join(BRIDGE_DIR, "desktop-probe-result.json");

const require = createRequire(import.meta.url);
const WebSocket = require("ws");

const args = process.argv.slice(2);
const headed = args.includes("--headed");
const wantEdge = args.includes("--browser=edge");

const CHROME_CANDIDATES = [
  path.join(process.env.ProgramFiles || "", "Google", "Chrome", "Application", "chrome.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "", "Google", "Chrome", "Application", "chrome.exe"),
  path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
];
const EDGE_CANDIDATES = [
  path.join(process.env["ProgramFiles(x86)"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
  path.join(process.env.ProgramFiles || "", "Microsoft", "Edge", "Application", "msedge.exe"),
];
const CANDIDATES = wantEdge ? [...EDGE_CANDIDATES, ...CHROME_CANDIDATES] : [...CHROME_CANDIDATES, ...EDGE_CANDIDATES];

function findBrowser() {
  for (const candidate of CANDIDATES) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForDevTools(port, deadline) {
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch("http://127.0.0.1:" + port + "/json/version");
      if (response.ok) return await response.json();
      lastError = "HTTP " + response.status;
    } catch (error) {
      lastError = error?.message ?? String(error);
    }
    await sleep(120);
  }
  throw new Error("DevTools endpoint never became ready on port " + port + " (" + lastError + ")");
}

async function createTarget(port, url) {
  const response = await fetch("http://127.0.0.1:" + port + "/json/new?" + encodeURIComponent(url), {
    method: "PUT",
  });
  if (!response.ok) throw new Error("could not create browser target: HTTP " + response.status);
  return await response.json();
}

function cdp(wsUrl) {
  const socket = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  let nextId = 1;
  const pending = new Map();

  const ready = new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });

  socket.on("message", (raw) => {
    let message = null;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!message.id) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message || "CDP error"));
    else entry.resolve(message.result);
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  return { ready, send, close: () => socket.close() };
}

const READ_STATE = `(function(){
  var v = document.getElementById('verdict');
  if (!v) return null;
  return JSON.stringify({
    kind: String(v.className || '').replace('verdict ', '').trim(),
    text: String(v.textContent || '').trim(),
    steps: document.querySelectorAll('.step').length
  });
})()`;

const READ_ALL = `(function(){
  var steps = Array.prototype.map.call(document.querySelectorAll('.step'), function(row){
    var badge = row.querySelector('.badge');
    var title = row.querySelector('.step-title');
    var detail = row.querySelector('.step-detail');
    return {
      status: badge ? String(badge.textContent || '').trim() : '',
      title: title ? String(title.textContent || '').trim() : '',
      detail: detail ? String(detail.textContent || '').trim() : ''
    };
  });
  var v = document.getElementById('verdict');
  return JSON.stringify({
    verdictClass: v ? String(v.className || '') : '',
    verdictText: v ? String(v.textContent || '').trim() : '',
    userAgent: navigator.userAgent,
    hasRTCPeerConnection: typeof window.RTCPeerConnection === 'function',
    hasRTCDataChannel: typeof window.RTCDataChannel === 'function',
    secureContext: !!window.isSecureContext,
    console: document.getElementById('console') ? String(document.getElementById('console').textContent || '') : '',
    steps: steps
  });
})()`;

async function main() {
  const browserPath = findBrowser();
  if (!browserPath) {
    console.error("No Chrome/Edge found. Install one or open WebRtcProbe.html manually.");
    process.exit(2);
  }
  if (!fs.existsSync(HTML_PATH)) {
    console.error("Missing probe HTML: " + HTML_PATH);
    process.exit(1);
  }

  const html = fs.readFileSync(HTML_PATH, "utf8");
  const embeddedHash = (fs.existsSync(TS_PATH) ? fs.readFileSync(TS_PATH, "utf8") : "").match(/sha256: ([0-9a-f]{64})/)?.[1] ?? null;

  const server = http.createServer((request, response) => {
    const url = String(request.url || "/");
    if (url === "/" || url.startsWith("/probe")) {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "permissions-policy": "interest-cohort=()",
      });
      response.end(html, "utf8");
      return;
    }
    if (url === "/favicon.ico") {
      response.writeHead(204).end();
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" }).end("not found");
  });

  await listen(server);
  const httpPort = server.address().port;
  const probeUrl = "http://127.0.0.1:" + httpPort + "/probe";

  const devPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hb-probe-profile-"));
  const browserArgs = [
    headed ? "--new-window" : "--headless=new",
    "--remote-debugging-port=" + devPort,
    "--remote-debugging-address=127.0.0.1",
    "--remote-allow-origins=*",
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--no-pings",
    "--mute-audio",
    "about:blank",
  ];

  console.log("browser : " + browserPath);
  console.log("headless: " + String(!headed));
  console.log("origin  : " + probeUrl);
  console.log("html    : " + HTML_PATH + " (" + String(html.length) + " bytes)");

  const child = spawn(browserPath, browserArgs, { stdio: "ignore" });
  const deadline = Date.now() + 30000;
  let client = null;

  try {
    await waitForDevTools(devPort, deadline);
    const target = await createTarget(devPort, probeUrl);
    client = cdp(target.webSocketDebuggerUrl);
    await client.ready;
    await client.send("Runtime.enable");

    const startedAt = Date.now();
    const limit = startedAt + 60000;
    let last = null;

    while (Date.now() < limit) {
      const evaluated = await client.send("Runtime.evaluate", {
        expression: READ_STATE,
        returnByValue: true,
        awaitPromise: false,
      });
      const value = evaluated?.result?.value;
      if (typeof value === "string") {
        last = JSON.parse(value);
        if ((last.kind === "pass" || last.kind === "fail") && last.steps > 0) break;
      }
      await sleep(250);
    }

    if (!last) throw new Error("probe page never reported a verdict");

    const collected = await client.send("Runtime.evaluate", { expression: READ_ALL, returnByValue: true });
    const detail = JSON.parse(collected.result.value);
    const verdict = String(detail.verdictClass || "").includes("pass") ? "PASS" : "FAIL";
    const failed = detail.steps.filter((s) => s.status === "FAIL");

    const record = {
      generatedAt: new Date().toISOString(),
      kind: "desktop-real-chromium",
      note: "Real WebRTC in a desktop Chromium build. NOT evidence for the Android WebView.",
      browserPath,
      headless: !headed,
      probeOrigin: probeUrl,
      probeHtmlSha256: embeddedHash,
      verdict,
      userAgent: detail.userAgent,
      hasRTCPeerConnection: detail.hasRTCPeerConnection,
      hasRTCDataChannel: detail.hasRTCDataChannel,
      secureContext: detail.secureContext,
      stepCount: detail.steps.length,
      failedSteps: failed.map((s) => s.title + " :: " + s.detail),
      steps: detail.steps,
      consoleTail: String(detail.console || "").split("\n").slice(-40).join("\n"),
      durationMs: Date.now() - startedAt,
    };

    fs.writeFileSync(OUT_PATH, JSON.stringify(record, null, 2), "utf8");

    console.log("");
    console.log("verdict : " + verdict + "   (" + String(record.durationMs) + "ms)");
    console.log("ua      : " + detail.userAgent);
    console.log("webrtc  : RTCPeerConnection=" + String(detail.hasRTCPeerConnection) + " RTCDataChannel=" + String(detail.hasRTCDataChannel) + " secureContext=" + String(detail.secureContext));
    console.log("steps   : " + String(detail.steps.length) + "   failed: " + String(failed.length));
    for (const step of detail.steps) {
      console.log("  [" + step.status + "] " + step.title + (step.detail ? "\n        " + step.detail : ""));
    }
    console.log("");
    console.log("written : " + path.relative(process.cwd(), OUT_PATH));

    if (verdict !== "PASS") process.exitCode = 1;
  } finally {
    try {
      if (client) client.close();
    } catch {}
    try {
      child.kill();
    } catch {}
    await sleep(300);
    try {
      server.close();
    } catch {}
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
}

main().catch((error) => {
  console.error("desktop probe failed: " + (error && error.message ? error.message : String(error)));
  process.exit(3);
});
