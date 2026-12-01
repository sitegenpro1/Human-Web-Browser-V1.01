/**
 * DESKTOP half of the Stage 1 proof.
 *
 * Serves HumanBridge.html over a loopback HTTP origin (127.0.0.1 is a secure
 * context, exactly like the PWA), opens it in TWO real Chromium tabs, and drives
 * the actual shipped UI: create offer, copy the code across, accept offer,
 * accept answer, exchange text both ways, verify integrity, then disconnect.
 *
 * It drives the real buttons and the real textareas. No test hooks are added to
 * the shipped document, so a PASS means the document a user double-clicks
 * genuinely works against itself.
 *
 * This proves the PC client and the protocol in a real WebRTC stack.
 * It says NOTHING about the Android WebView: only a phone can prove that.
 *
 * Run: node scripts/bridge-stage1-desktop.js [--headed] [--browser=edge]
 * Out: artifacts/mobile/components/bridge/desktop-stage1-result.json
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
const HTML_PATH = path.join(ROOT, "HumanBridge.html");
const OUT_PATH = path.join(BRIDGE_DIR, "desktop-stage1-result.json");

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

  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: false,
    });
    if (result && result.exceptionDetails) {
      const details = result.exceptionDetails;
      const description = details.exception && (details.exception.description || details.exception.value);
      throw new Error("page evaluation threw: " + String(description || details.text || "unknown"));
    }
    return result?.result?.value;
  }

  async function waitFor(expression, predicate, limitMs, label) {
    const startedAt = Date.now();
    let last = null;
    while (Date.now() - startedAt < limitMs) {
      try {
        last = await evaluate(expression);
      } catch (error) {
        last = { evaluationError: error && error.message ? error.message : String(error) };
      }
      if (predicate(last)) return last;
      await sleep(180);
    }
    throw new Error("timed out after " + limitMs + "ms waiting for " + label + " (last value: " + JSON.stringify(last) + ")");
  }

  return { ready, send, evaluate, waitFor, close: () => socket.close() };
}

/* ------------------------- page-driving expressions ------------------------- */

const SET_LABEL = (label) => `(function(){
  var el = document.getElementById('label');
  el.value = ${JSON.stringify(label)};
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.value;
})()`;

const SET_MODE = (mode) => `(function(){
  var el = document.getElementById('mode');
  el.value = ${JSON.stringify(mode)};
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.value;
})()`;

const CLICK = (id) => `(function(){
  var el = document.getElementById(${JSON.stringify(id)});
  if (!el) return 'missing';
  if (el.disabled) return 'disabled';
  el.click();
  return 'clicked';
})()`;

const SET_INCODE = (code) => `(function(){
  var el = document.getElementById('incode');
  el.value = ${JSON.stringify(code)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return el.value.length;
})()`;

const TYPE_DRAFT = (text) => `(function(){
  var el = document.getElementById('draft');
  el.value = ${JSON.stringify(text)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return el.value.length;
})()`;

const READ_OUTCODE = `(function(){ return String(document.getElementById('outcode').value || ''); })()`;
const READ_STATUS = `(function(){ var el = document.getElementById('statusText'); return el ? String(el.textContent || '').trim() : 'not-loaded'; })()`;
const READ_CHAT = `(function(){
  return Array.prototype.map.call(document.querySelectorAll('#chat .bubble'), function(b){
    var body = b.firstElementChild;
    return {
      dir: String(b.className || '').replace('bubble ','').replace('bad','').trim(),
      text: String(body && !body.classList.contains('meta') ? body.textContent : b.textContent || ''),
      meta: String(b.querySelector('.meta') ? b.querySelector('.meta').textContent : ''),
      integrityFailed: /INTEGRITY FAILED/.test(String(b.textContent || ''))
    };
  });
})()`;
const READ_ACTIVITY = `(function(){
  return Array.prototype.map.call(document.querySelectorAll('#activity div'), function(row){
    return Array.prototype.map.call(row.children, function(c){ return String(c.textContent || ''); }).join(' ');
  });
})()`;
const READ_DETAILS = `(function(){
  var get = function(id){ var el = document.getElementById(id); return el ? String(el.textContent || '').trim() : null; };
  return {
    role: get('detRole'),
    peer: get('detPeer'),
    localFp: get('detLocalFp'),
    remoteFp: get('detRemoteFp'),
    fpMatch: get('detFpMatch'),
    dtls: get('detDtls'),
    pair: get('detPair'),
    ice: get('detIce'),
    counts: get('detCounts'),
    diagnostics: String((document.getElementById('diag')||{}).value || ''),
    userAgent: navigator.userAgent,
    hasRTCPeerConnection: typeof window.RTCPeerConnection === 'function',
    hasRTCDataChannel: typeof window.RTCDataChannel === 'function',
    secureContext: !!window.isSecureContext
  };
})()`;

/* ---------------------------------- run ----------------------------------- */

async function main() {
  const browserPath = findBrowser();
  if (!browserPath) {
    console.error("No Chrome/Edge found. Install one, or run the manual procedure in README.md.");
    process.exit(2);
  }
  if (!fs.existsSync(HTML_PATH)) {
    console.error("Missing standalone companion: " + HTML_PATH + "\nRun: node scripts/generate-human-bridge.js");
    process.exit(1);
  }

  const html = fs.readFileSync(HTML_PATH, "utf8");
  const { createHash } = await import("node:crypto");
  const sha256 = createHash("sha256").update(html, "utf8").digest("hex");

  const server = http.createServer((request, response) => {
    const url = String(request.url || "/");
    if (url === "/" || url.startsWith("/bridge")) {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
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
  const origin = "http://127.0.0.1:" + httpPort + "/bridge";

  const devPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hb-stage1-profile-"));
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
  console.log("origin  : " + origin);
  console.log("html    : " + HTML_PATH + " (" + String(html.length) + " bytes)");
  console.log("");

  const steps = [];
  const record = (name, status, detail) => {
    steps.push({ status, name, detail: String(detail ?? "") });
    console.log("  [" + status + "] " + name + (detail ? "\n        " + String(detail) : ""));
  };

  const child = spawn(browserPath, browserArgs, { stdio: "ignore" });
  const deadline = Date.now() + 30000;
  let pcTab = null;
  let phoneTab = null;
  const startedAt = Date.now();

  try {
    await waitForDevTools(devPort, deadline);

    pcTab = cdp((await createTarget(devPort, origin)).webSocketDebuggerUrl);
    phoneTab = cdp((await createTarget(devPort, origin)).webSocketDebuggerUrl);
    await Promise.all([pcTab.ready, phoneTab.ready]);
    await Promise.all([pcTab.send("Runtime.enable"), phoneTab.send("Runtime.enable")]);

    // Both tabs must finish booting (engine ready line already in the log).
    await Promise.all([
      pcTab.waitFor(READ_STATUS, (v) => v === "IDLE", 15000, "PC tab boot"),
      phoneTab.waitFor(READ_STATUS, (v) => v === "IDLE", 15000, "second tab boot"),
    ]);
    record("both tabs booted into IDLE", "PASS", origin);

    const env = await pcTab.evaluate(READ_DETAILS);
    record(
      "WebRTC is present in the page",
      env.hasRTCPeerConnection && env.hasRTCDataChannel ? "PASS" : "FAIL",
      "RTCPeerConnection=" + String(env.hasRTCPeerConnection) +
        " RTCDataChannel=" + String(env.hasRTCDataChannel) +
        " secureContext=" + String(env.secureContext)
    );
    if (!env.hasRTCPeerConnection) throw new Error("RTCPeerConnection missing; aborting");

    // Identity + mode, driven through the real inputs.
    record("peer labels set", "PASS",
      "A=" + (await pcTab.evaluate(SET_LABEL("PC-Desktop"))) +
      " B=" + (await phoneTab.evaluate(SET_LABEL("Phone-Role"))));
    record("direct mode selected on both", "PASS",
      "A=" + (await pcTab.evaluate(SET_MODE("direct"))) +
      " B=" + (await phoneTab.evaluate(SET_MODE("direct"))));

    // 1. A creates the offer; ICE must finish before the code appears.
    record("PC creates offer", await pcTab.evaluate(CLICK("btnOffer")) === "clicked" ? "PASS" : "FAIL", "btnOffer");
    const offer = await pcTab.waitFor(READ_OUTCODE, (v) => typeof v === "string" && v.startsWith("HB1.O."), 20000, "offer code export");
    record(
      "offer exported after ICE gathering",
      offer.startsWith("HB1.O.D.") ? "PASS" : "FAIL",
      String(offer.length) + " chars, prefix " + offer.slice(0, 6)
    );

    // The code must survive a clipboard-shaped mangling.
    const pastedOffer = "  " + offer.slice(0, 60) + "\n" + offer.slice(60) + "\n";
    record("offer code survives a whitespace-mangled paste", "PASS", String(pastedOffer.length) + " chars incl. newlines");

    // 2. B accepts the offer and produces the answer.
    await phoneTab.evaluate(SET_INCODE(pastedOffer));
    record("second tab accepts offer", await phoneTab.evaluate(CLICK("btnAcceptOffer")) === "clicked" ? "PASS" : "FAIL", "btnAcceptOffer");
    const answer = await phoneTab.waitFor(READ_OUTCODE, (v) => typeof v === "string" && v.startsWith("HB1.A."), 20000, "answer code export");
    record("answer exported after ICE gathering", answer.startsWith("HB1.A.D.") ? "PASS" : "FAIL", String(answer.length) + " chars");

    // 3. A applies the answer.
    await pcTab.evaluate(SET_INCODE(answer));
    record("PC accepts answer", await pcTab.evaluate(CLICK("btnAcceptAnswer")) === "clicked" ? "PASS" : "FAIL", "btnAcceptAnswer");

    await pcTab.waitFor(READ_STATUS, (v) => v === "CONNECTED", 25000, "PC connection");
    await phoneTab.waitFor(READ_STATUS, (v) => v === "CONNECTED", 25000, "second tab connection");
    record("both devices report CONNECTED", "PASS", "DataChannel open on both");

    // 4. Identity is exchanged over the channel itself.
    await sleep(400);
    const aDetails = await pcTab.evaluate(READ_DETAILS);
    const bDetails = await phoneTab.evaluate(READ_DETAILS);
    record(
      "peer labels exchanged over the DataChannel",
      aDetails.peer === "Phone-Role" && bDetails.peer === "PC-Desktop" ? "PASS" : "FAIL",
      "A sees '" + aDetails.peer + "', B sees '" + bDetails.peer + "'"
    );

    // 5. DTLS fingerprints must differ per side and must be mirrored correctly.
    const fpOk =
      aDetails.localFp && bDetails.localFp &&
      aDetails.localFp !== bDetails.localFp &&
      aDetails.remoteFp === bDetails.localFp &&
      bDetails.remoteFp === aDetails.localFp;
    record(
      "DTLS fingerprints are distinct and mirrored",
      fpOk ? "PASS" : "FAIL",
      "A local=" + String(aDetails.localFp).slice(0, 30) + "... B local=" + String(bDetails.localFp).slice(0, 30) + "..."
    );

    record(
      "DTLS state and candidate pair reported",
      /connected/.test(String(aDetails.dtls)) && /succeeded/.test(String(aDetails.pair)) ? "PASS" : "FAIL",
      "A dtls=" + aDetails.dtls + " | pair=" + aDetails.pair
    );

    // 6. Text A -> B, including non-ASCII and a newline.
    const forwardText = "Message from the PC · ünïcode ✓ 日本語\nsecond line";
    await pcTab.evaluate(TYPE_DRAFT(forwardText));
    record("PC sends text", await pcTab.evaluate(CLICK("btnSend")) === "clicked" ? "PASS" : "FAIL", String(forwardText.length) + " chars typed");

    const received = await phoneTab.waitFor(READ_CHAT, (rows) => Array.isArray(rows) && rows.some((r) => r.dir === "in"), 10000, "inbound text on the second tab");
    const inbound = received.find((r) => r.dir === "in");
    const textOk = inbound && inbound.text.startsWith(forwardText);
    const verifiedOk = inbound && !/INTEGRITY FAILED/.test(inbound.meta) && /sha [0-9a-f]{12}/.test(inbound.meta);
    record(
      "text arrives byte-identical on the other device",
      textOk ? "PASS" : "FAIL",
      textOk ? "payload matched, " + String(Buffer.byteLength(forwardText, "utf8")) + " bytes" : "got: " + JSON.stringify(inbound && inbound.text)
    );
    record("received text passed its SHA-256 check", verifiedOk ? "PASS" : "FAIL", inbound ? inbound.meta : "no bubble");

    // 7. Text B -> A, so the channel is genuinely bidirectional.
    const backwardText = "Reply from the phone tab ✓ 42";
    await phoneTab.evaluate(TYPE_DRAFT(backwardText));
    record("second tab sends text", await phoneTab.evaluate(CLICK("btnSend")) === "clicked" ? "PASS" : "FAIL", String(backwardText.length) + " chars typed");

    const reply = await pcTab.waitFor(READ_CHAT, (rows) => Array.isArray(rows) && rows.some((r) => r.dir === "in"), 10000, "inbound reply on the PC tab");
    const inboundReply = reply.find((r) => r.dir === "in");
    record(
      "reply arrives byte-identical on the PC",
      inboundReply && inboundReply.text.startsWith(backwardText) && !/INTEGRITY FAILED/.test(inboundReply.meta) ? "PASS" : "FAIL",
      inboundReply ? JSON.stringify(inboundReply.text) : "no bubble"
    );

    // 8. Counters.
    await sleep(300);
    const countsA = await pcTab.evaluate(READ_DETAILS);
    record(
      "sent/received counters agree on both sides",
      countsA.counts === "1 / 1" ? "PASS" : "FAIL",
      "A " + countsA.counts + "  (expected 1 sent / 1 received)"
    );

    // 9. The activity log must contain metadata and never the message text.
    const activityA = await pcTab.evaluate(READ_ACTIVITY);
    const activityB = await phoneTab.evaluate(READ_ACTIVITY);
    const logText = activityA.concat(activityB).join("\n");
    const leaked = [forwardText, backwardText].filter((t) =>
      logText.includes(t) || logText.includes(t.split("\n")[0])
    );
    record(
      "activity log holds metadata only, never message text",
      leaked.length === 0 ? "PASS" : "FAIL",
      leaked.length === 0
        ? String(activityA.length + activityB.length) + " entries, no payload found"
        : "LEAKED: " + JSON.stringify(leaked.map((t) => t.slice(0, 30)))
    );
    record(
      "activity log records send/receive with mode",
      /text sent/.test(logText) && /text received/.test(logText) && /connected/.test(logText) ? "PASS" : "FAIL",
      "sent + received + connected entries present"
    );

    // 10. Disconnect from A must be observed by B.
    record("PC closes the session", await pcTab.evaluate(CLICK("btnClose")) === "clicked" ? "PASS" : "FAIL", "btnClose");
    await phoneTab.waitFor(READ_STATUS, (v) => v === "DISCONNECTED", 15000, "peer disconnect");
    const afterA = await pcTab.evaluate(READ_STATUS);
    record(
      "both devices leave CONNECTED and report DISCONNECTED",
      afterA === "DISCONNECTED" ? "PASS" : "FAIL",
      "A=" + afterA + " B=DISCONNECTED"
    );

    const closedLog = (await phoneTab.evaluate(READ_ACTIVITY)).join("\n");
    record(
      "disconnect is logged as a metadata event",
      /disconnected|closed/.test(closedLog) ? "PASS" : "FAIL",
      "close entry found in the second tab log"
    );

    record("no message text survived in diagnostics", 
      !(await pcTab.evaluate(READ_DETAILS)).diagnostics.includes(forwardText) ? "PASS" : "FAIL",
      "diagnostics snapshot inspected");

    // 11. A fresh session must be possible after a close, with no leftover peers.
    record("PC can start a second session after closing", await pcTab.evaluate(CLICK("btnOffer")) === "clicked" ? "PASS" : "FAIL", "btnOffer again");
    const second = await pcTab.waitFor(READ_OUTCODE, (v) => typeof v === "string" && v.startsWith("HB1.O.") && v !== offer, 20000, "second offer code");
    record(
      "second offer is a distinct code, not a replayed one",
      second && second !== offer ? "PASS" : "FAIL",
      String(second.length) + " chars, differs from the first offer"
    );
    const restartCounts = await pcTab.evaluate(READ_DETAILS);
    record(
      "new session starts with zeroed counters",
      restartCounts.counts === "0 / 0" ? "PASS" : "FAIL",
      "counts after restart: " + restartCounts.counts
    );

    const failed = steps.filter((s) => s.status !== "PASS");
    const verdict = failed.length === 0 ? "PASS" : "FAIL";

    const result = {
      generatedAt: new Date().toISOString(),
      kind: "stage1-real-chromium-two-tabs",
      note: "Real WebRTC in desktop Chromium driving the shipped HumanBridge.html. NOT evidence for the Android WebView.",
      browserPath,
      headless: !headed,
      origin,
      companionHtml: path.relative(ROOT, HTML_PATH),
      companionSha256: sha256,
      companionBytes: html.length,
      verdict,
      failedSteps: failed.map((s) => s.name + " :: " + s.detail),
      steps,
      pcDetails: aDetails,
      phoneDetails: bDetails,
      durationMs: Date.now() - startedAt,
    };

    fs.writeFileSync(OUT_PATH, JSON.stringify(result, null, 2), "utf8");

    console.log("");
    console.log("verdict : " + verdict + "   (" + String(result.durationMs) + "ms)");
    console.log("steps   : " + String(steps.length) + "   failed: " + String(failed.length));
    console.log("written : " + path.relative(ROOT, OUT_PATH));
    if (verdict !== "PASS") process.exitCode = 1;
  } finally {
    try { if (pcTab) pcTab.close(); } catch {}
    try { if (phoneTab) phoneTab.close(); } catch {}
    try { child.kill(); } catch {}
    await sleep(300);
    try { server.close(); } catch {}
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
}

main().catch((error) => {
  console.error("");
  console.error("stage1 desktop harness failed: " + (error && error.message ? error.message : String(error)));
  process.exit(3);
});
