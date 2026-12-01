/**
 * HUMAN BRIDGE - shared session engine (Stage 1)
 *
 * One protocol implementation, embedded into both the Android bridge document
 * and the standalone PC companion HTML, so both clients speak byte-identical
 * signalling and message formats.
 *
 * Pure logic: no DOM, no React, no globals. Injected into templates by
 * scripts/generate-human-bridge.js and unit-tested directly in Node against a
 * mock RTCPeerConnection.
 *
 * STAGE 1 SCOPE
 *  - Manual offer/answer exchange through copy/paste (no server of any kind).
 *  - ICE gathering is awaited before SDP export (hard timeout, then partial).
 *  - Two modes: "direct" (iceServers: [], same network) and "stun" (one
 *    configurable public STUN server, disclosed to the user). Never TURN.
 *  - Bidirectional text over one ordered RTCDataChannel.
 *  - Per-message SHA-256 so the receiver can verify integrity.
 *  - Metadata-only activity log. Message text is never written into a log
 *    entry, never persisted, and lives only in memory for display.
 */

/* ------------------------------ SHA-256 ------------------------------- */

function hbUtf8Bytes(str) {
  var out = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff) {
      var c2 = str.charCodeAt(i + 1);
      i++;
      var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return out;
}

var HB_SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function hbSha256Hex(text) {
  var bytes = hbUtf8Bytes(String(text));
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var msgLen = bytes.length;
  var bitLenHi = Math.floor((msgLen * 8) / 0x100000000);
  var bitLenLo = (msgLen * 8) >>> 0;

  bytes = bytes.concat([0x80]);
  while (bytes.length % 64 !== 56) bytes.push(0x00);
  bytes.push((bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff, (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff);
  bytes.push((bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff, (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff);

  var W = new Array(64);
  for (var offset = 0; offset < bytes.length; offset += 64) {
    for (var t = 0; t < 16; t++) {
      W[t] = (bytes[offset + t * 4] << 24) | (bytes[offset + t * 4 + 1] << 16) | (bytes[offset + t * 4 + 2] << 8) | bytes[offset + t * 4 + 3];
    }
    for (var t2 = 16; t2 < 64; t2++) {
      var w15 = W[t2 - 15];
      var w2 = W[t2 - 2];
      var s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      var s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[t2] = (W[t2 - 16] + s0 + W[t2 - 7] + s1) | 0;
    }
    var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (var t3 = 0; t3 < 64; t3++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ (~e & g);
      var temp1 = (h + S1 + ch + HB_SHA256_K[t3] + W[t3]) | 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var temp2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0;
      d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }

  var hex = "";
  for (var k = 0; k < 8; k++) {
    var v = H[k] >>> 0;
    hex += ("00000000" + v.toString(16)).slice(-8);
  }
  return hex;
}

/* --------------------------- base64 / codec --------------------------- */

function hbBtoa(ascii) {
  if (typeof btoa === "function") return btoa(ascii);
  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var out = "";
  for (var i = 0; i < ascii.length; i += 3) {
    var c1 = ascii.charCodeAt(i);
    var c2 = ascii.charCodeAt(i + 1);
    var c3 = ascii.charCodeAt(i + 2);
    var e1 = c1 >> 2;
    var e2 = ((c1 & 3) << 4) | ((isNaN(c2) ? 0 : c2) >> 4);
    var e3 = isNaN(c2) ? 64 : (((c2 & 15) << 2) | ((isNaN(c3) ? 0 : c3) >> 6));
    var e4 = isNaN(c3) ? 64 : (c3 & 63);
    out += B64.charAt(e1) + B64.charAt(e2) + (e3 === 64 ? "=" : B64.charAt(e3)) + (e4 === 64 ? "=" : B64.charAt(e4));
  }
  return out;
}

function hbAtob(b64) {
  if (typeof atob === "function") return atob(b64);
  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var clean = String(b64).replace(/[^A-Za-z0-9+/]/g, "");
  var out = "";
  for (var i = 0; i < clean.length; i += 4) {
    var e1 = B64.indexOf(clean.charAt(i));
    var e2 = B64.indexOf(clean.charAt(i + 1));
    var e3 = B64.indexOf(clean.charAt(i + 2));
    var e4 = B64.indexOf(clean.charAt(i + 3));
    out += String.fromCharCode((e1 << 2) | (e2 >> 4));
    if (e3 !== -1 && clean.charAt(i + 2) !== "=") out += String.fromCharCode(((e2 & 15) << 4) | (e3 >> 2));
    if (e4 !== -1 && clean.charAt(i + 3) !== "=") out += String.fromCharCode(((e3 & 3) << 6) | e4);
  }
  return out;
}

var HB_CODE_PREFIX = "HB1";
var HB_CODE_VERSION = 1;

function hbUtf8BytesToAscii(str) {
  var bytes = hbUtf8Bytes(str);
  var out = "";
  for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function decodeAsciiUtf8(ascii) {
  var out = "";
  for (var i = 0; i < ascii.length; i++) {
    var c = ascii.charCodeAt(i);
    if (c < 0x80) {
      out += String.fromCharCode(c);
    } else if (c < 0xe0) {
      out += String.fromCharCode(((c & 0x1f) << 6) | (ascii.charCodeAt(++i) & 0x3f));
    } else if (c < 0xf0) {
      out += String.fromCharCode(((c & 0x0f) << 12) | ((ascii.charCodeAt(++i) & 0x3f) << 6) | (ascii.charCodeAt(++i) & 0x3f));
    } else {
      var cp = ((c & 0x07) << 18) | ((ascii.charCodeAt(++i) & 0x3f) << 12) | ((ascii.charCodeAt(++i) & 0x3f) << 6) | (ascii.charCodeAt(++i) & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

/**
 * Wire format:
 *   HB1.<O|A>.<D|S>.<base64url payload>.<10-hex checksum>
 *
 * O = offer, A = answer. D = direct (no STUN), S = STUN mode.
 * The checksum covers the payload, so a truncated or edited code is rejected
 * before it reaches the peer connection.
 */
function hbEncodeCode(kind, mode, payload) {
  var json = JSON.stringify(payload);
  var b64 = hbBtoa(hbUtf8BytesToAscii(json))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  var sum = hbSha256Hex(b64).slice(0, 10);
  return HB_CODE_PREFIX + "." + (kind === "offer" ? "O" : "A") + "." + (mode === "stun" ? "S" : "D") + "." + b64 + "." + sum;
}

function hbDecodeCode(code) {
  var raw = String(code == null ? "" : code).trim().replace(/\s+/g, "");
  if (!raw) return { ok: false, error: "No code given." };
  var parts = raw.split(".");
  if (parts.length !== 5) {
    return { ok: false, error: "This is not a Human Bridge code (expected 5 dot-separated parts, got " + parts.length + ")." };
  }
  if (parts[0] !== HB_CODE_PREFIX) {
    return { ok: false, error: "Unknown code version '" + parts[0] + "'. Expected " + HB_CODE_PREFIX + "." };
  }
  if (parts[1] !== "O" && parts[1] !== "A") {
    return { ok: false, error: "Unknown code kind '" + parts[1] + "'. Expected O (offer) or A (answer)." };
  }
  if (parts[2] !== "D" && parts[2] !== "S") {
    return { ok: false, error: "Unknown code mode '" + parts[2] + "'. Expected D (direct) or S (STUN)." };
  }
  var payloadB64 = parts[3];
  var sum = parts[4].toLowerCase();
  var computed = hbSha256Hex(payloadB64).slice(0, 10);
  if (sum !== computed) {
    return {
      ok: false,
      error: "Code checksum mismatch - it was truncated, altered, or copied incompletely.",
      expected: computed,
      actual: sum,
    };
  }
  var json = null;
  try {
    var ascii = hbAtob(payloadB64.replace(/-/g, "+").replace(/_/g, "/"));
    json = JSON.parse(decodeAsciiUtf8(ascii));
  } catch (e) {
    return { ok: false, error: "Code payload is not readable: " + (e && e.message ? e.message : String(e)) };
  }
  if (!json || typeof json !== "object") return { ok: false, error: "Code payload is empty." };
  if (json.v !== HB_CODE_VERSION) {
    return { ok: false, error: "Code payload version " + String(json.v) + " is not supported (engine is v" + HB_CODE_VERSION + ")." };
  }
  if (typeof json.sdp !== "string" || json.sdp.indexOf("v=") !== 0) {
    return { ok: false, error: "Code payload does not contain a valid SDP session." };
  }
  return {
    ok: true,
    kind: parts[1] === "O" ? "offer" : "answer",
    mode: parts[2] === "S" ? "stun" : "direct",
    payload: { v: json.v, id: String(json.id || ""), label: String(json.l || "Peer"), sdp: json.sdp },
  };
}

/* -------------------------- SDP inspection --------------------------- */

function hbSdpFingerprint(sdp) {
  var match = /a=fingerprint:([A-Za-z0-9\-]+)\s+([0-9A-Fa-f:]+)/.exec(String(sdp || ""));
  if (!match) return null;
  return { algorithm: match[1].toLowerCase(), value: match[2].toLowerCase() };
}

function hbSdpCandidates(sdp) {
  var lines = String(sdp || "").split(/\r?\n/);
  var info = { count: 0, host: 0, srflx: 0, relay: 0, mdns: 0, protocols: [] };
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line.indexOf("a=candidate:") !== 0) continue;
    info.count += 1;
    var parts = line.split(/\s+/);
    var kind = parts[7] || "";
    if (kind === "host") info.host += 1;
    else if (kind === "srflx") info.srflx += 1;
    else if (kind === "relay") info.relay += 1;
    var address = parts[4] || "";
    if (/\.local$/i.test(address)) info.mdns += 1;
    var proto = parts[2] || "";
    if (proto && info.protocols.indexOf(proto) === -1) info.protocols.push(proto);
  }
  return info;
}

function hbShortFingerprint(fp) {
  if (!fp || !fp.value) return "none";
  return fp.algorithm + ":" + fp.value.slice(0, 23) + "...";
}

/* ----------------------------- the engine ---------------------------- */

var HB_MAX_TEXT = 32 * 1024;
var HB_STUN_URL_DEFAULT = "stun:stun.l.google.com:19302";

function createHumanBridge(options) {
  var opts = options || {};
  var factory = opts.factory;
  var onEvent = typeof opts.onEvent === "function" ? opts.onEvent : function () {};
  var now = typeof opts.now === "function" ? opts.now : function () { return Date.now(); };
  var setTimeoutFn = typeof opts.setTimeout === "function" ? opts.setTimeout : function (f, ms) { return setTimeout(f, ms); };
  var clearTimeoutFn = typeof opts.clearTimeout === "function" ? opts.clearTimeout : function (h) { clearTimeout(h); };
  var label = String(opts.label || "Human Bridge peer");
  var mode = opts.mode === "stun" ? "stun" : "direct";
  var stunUrl = String(opts.stunUrl || HB_STUN_URL_DEFAULT);
  var gatherTimeoutMs = typeof opts.gatherTimeoutMs === "number" ? opts.gatherTimeoutMs : 9000;
  var connectTimeoutMs = typeof opts.connectTimeoutMs === "number" ? opts.connectTimeoutMs : 45000;
  var sha = typeof opts.sha256Hex === "function" ? opts.sha256Hex : hbSha256Hex;

  var sessionId = String(opts.sessionId || "");
  var role = "idle"; // idle | offerer | answerer
  var state = "idle"; // idle|gathering|offering|answering|connecting|open|failed|closed
  var pc = null;
  var channel = null;
  var localFp = null;
  var remoteFp = null;
  var remoteLabel = null;
  var pendingCandidates = [];
  var sentCount = 0;
  var recvCount = 0;
  var lastStats = null;
  var connectTimer = null;
  var gatherTimer = null;
  var closedReason = null;
  var messageSeq = 0;
  var handledTypes = [];

  function emit(type, payload) {
    try {
      onEvent(Object.assign({ type: type, ts: now(), mode: mode, sessionId: sessionId }, payload || {}));
    } catch (e) {
      /* an observer must never break the engine */
    }
  }

  function log(level, message, extra) {
    emit("log", Object.assign({ level: level, message: String(message) }, extra || {}));
  }

  function setState(next, reason) {
    if (state === next) return;
    state = next;
    emit("status", { state: next, reason: reason || null });
  }

  function iceServers() {
    return mode === "stun" ? [{ urls: stunUrl }] : [];
  }

  function makePeer() {
    if (typeof factory !== "function") throw new Error("RTCPeerConnection is not available in this environment");
    var config = { iceServers: iceServers() };
    var peer;
    try {
      peer = new factory(config);
    } catch (e) {
      peer = factory(config);
    }
    peer.onicecandidate = function (event) {
      if (event && event.candidate) pendingCandidates.push(event.candidate);
      else if (event) log("info", "ICE gathering finished");
    };
    peer.onconnectionstatechange = function () {
      var cs = peer.connectionState;
      emit("connectionstate", { connectionState: cs, iceConnectionState: peer.iceConnectionState });
      if (cs === "failed") finishFail("Connection failed (ICE/DTLS did not complete).");
      if (cs === "disconnected") log("warn", "Transport reported disconnected; waiting for recovery");
      if (cs === "connected") clearConnectTimer();
    };
    peer.oniceconnectionstatechange = function () {
      emit("icestate", { iceConnectionState: peer.iceConnectionState });
    };
    return peer;
  }

  function clearConnectTimer() {
    if (connectTimer) {
      clearTimeoutFn(connectTimer);
      connectTimer = null;
    }
  }

  function armConnectTimer() {
    clearConnectTimer();
    connectTimer = setTimeoutFn(function () {
      if (state === "open" || state === "closed" || state === "failed") return;
      finishFail("Timed out after " + Math.round(connectTimeoutMs / 1000) + "s waiting for the peer to connect.");
    }, connectTimeoutMs);
  }

  function finishFail(reason) {
    clearConnectTimer();
    if (state === "failed" || state === "closed") return;
    log("error", reason);
    setState("failed", reason);
    emit("failure", { reason: reason });
    hardClose("failed");
  }

  function detachChannel() {
    if (!channel) return;
    try { channel.onopen = null; } catch (e) {}
    try { channel.onclose = null; } catch (e) {}
    try { channel.onerror = null; } catch (e) {}
    try { channel.onmessage = null; } catch (e) {}
  }

  function hardClose(reason) {
    clearConnectTimer();
    if (gatherTimer) {
      clearTimeoutFn(gatherTimer);
      gatherTimer = null;
    }
    detachChannel();
    if (channel) {
      try { if (channel.readyState !== "closed") channel.close(); } catch (e) {}
    }
    if (pc) {
      try { pc.close(); } catch (e) {}
    }
    channel = null;
    pc = null;
    pendingCandidates = [];
    closedReason = reason || closedReason;
  }

  /* ------------------------- channel wiring ------------------------- */

  function wireChannel(ch) {
    channel = ch;
    try { ch.binaryType = "arraybuffer"; } catch (e) {}
    ch.onopen = function () {
      clearConnectTimer();
      setState("open", "DataChannel open");
      emit("open", { label: label, remoteLabel: remoteLabel });
      log("info", "DataChannel open; DTLS is active for this transport");
      try {
        ch.send(JSON.stringify({ t: "hello", v: HB_CODE_VERSION, l: label, ts: now() }));
      } catch (e) {
        log("warn", "Could not send hello: " + (e && e.message ? e.message : String(e)));
      }
      refreshStats();
    };
    ch.onclose = function () {
      if (state === "closed" || state === "failed") return;
      setState("closed", "Peer closed the channel");
      log("info", "DataChannel closed by peer");
      emit("closed", { reason: "Peer closed the channel", byPeer: true });
      hardClose("peer closed");
    };
    ch.onerror = function (event) {
      log("error", "DataChannel error: " + (event && event.error ? event.error.message || event.error : "unknown"));
    };
    ch.onmessage = function (event) {
      handlePayload(event ? event.data : null);
    };
  }

  function handlePayload(data) {
    var parsed = null;
    if (typeof data === "string") {
      try { parsed = JSON.parse(data); } catch (e) { parsed = null; }
    } else {
      log("warn", "Ignored a binary frame; Stage 1 carries text only");
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      log("warn", "Ignored an unreadable frame");
      return;
    }
    if (parsed.t === "hello") {
      remoteLabel = String(parsed.l || "Peer");
      handledTypes.push("hello");
      log("info", "Peer identified as '" + remoteLabel + "'");
      emit("peer", { label: remoteLabel });
      return;
    }
    if (parsed.t === "bye") {
      setState("closed", "Peer ended the session");
      log("info", "Peer sent a goodbye");
      emit("closed", { reason: "Peer ended the session", byPeer: true });
      hardClose("peer said bye");
      return;
    }
    if (parsed.t === "msg") {
      var text = typeof parsed.text === "string" ? parsed.text : "";
      var declared = typeof parsed.sha === "string" ? parsed.sha.toLowerCase() : "";
      var actual = sha(text);
      var verified = declared === actual;
      recvCount += 1;
      handledTypes.push("msg");
      if (!verified) {
        log("error", "Integrity check FAILED for incoming message " + String(parsed.id || "?"));
        emit("integrity", { id: String(parsed.id || ""), ok: false, expected: declared, actual: actual });
      }
      emit("message", {
        direction: "in",
        id: String(parsed.id || ""),
        text: text,
        sha: actual,
        verified: verified,
        sentAt: typeof parsed.ts === "number" ? parsed.ts : null,
        bytes: hbUtf8Bytes(text).length,
      });
      return;
    }
    log("warn", "Ignored unknown frame type '" + String(parsed.t || "") + "'");
  }

  /* --------------------------- gathering ---------------------------- */

  function waitForGathering(peer) {
    return new Promise(function (resolve) {
      var done = false;
      function finish(complete) {
        if (done) return;
        done = true;
        if (gatherTimer) {
          clearTimeoutFn(gatherTimer);
          gatherTimer = null;
        }
        try { peer.onicegatheringstatechange = null; } catch (e) {}
        resolve({ complete: complete, candidates: pendingCandidates.length });
      }
      if (peer.iceGatheringState === "complete") {
        finish(true);
        return;
      }
      peer.onicegatheringstatechange = function () {
        if (peer.iceGatheringState === "complete") finish(true);
      };
      gatherTimer = setTimeoutFn(function () {
        log("warn", "ICE gathering did not complete within " + Math.round(gatherTimeoutMs / 1000) + "s; exporting what was gathered");
        finish(false);
      }, gatherTimeoutMs);
    });
  }

  function exportCode(kind) {
    var sdp = pc.localDescription && pc.localDescription.sdp ? pc.localDescription.sdp : "";
    if (!sdp) throw new Error("No local SDP to export");
    localFp = hbSdpFingerprint(sdp);
    var candidates = hbSdpCandidates(sdp);
    var code = hbEncodeCode(kind, mode, { v: HB_CODE_VERSION, id: sessionId, l: label, sdp: sdp });
    emit("code", {
      kind: kind,
      code: code,
      bytes: sdp.length,
      fingerprint: localFp,
      candidates: candidates,
      complete: false,
    });
    log(
      "info",
      "Exported " + kind + " code (" + String(code.length) + " chars): " + String(candidates.count) +
        " ICE candidate(s), " + String(candidates.mdns) + " mDNS, " + String(candidates.relay) + " relay"
    );
    if (candidates.relay > 0) log("warn", "A relay candidate appeared; Stage 1 expects host candidates only");
    if (candidates.count === 0) log("warn", "No ICE candidates in the SDP; the peer will not be reachable");
    return code;
  }

  /* ----------------------------- flows ------------------------------ */

  async function startOffer(overrideMode) {
    if (state !== "idle") throw new Error("Engine is not idle (state=" + state + ")");
    if (overrideMode === "stun" || overrideMode === "direct") mode = overrideMode;
    role = "offerer";
    pendingCandidates = [];
    try {
      pc = makePeer();
    } catch (e) {
      finishFail("Could not create RTCPeerConnection: " + (e && e.message ? e.message : String(e)));
      throw e;
    }
    setState("gathering", "Creating offer");
    log("info", "Mode=" + mode + (mode === "stun" ? " (STUN: " + stunUrl + ")" : " (no STUN, no TURN)"));

    var ch = pc.createDataChannel("human-bridge-text", { ordered: true });
    wireChannel(ch);

    var offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    setState("gathering", "Waiting for ICE gathering");
    await waitForGathering(pc);
    var code = exportCode("offer");
    setState("offering", "Offer ready; send it to the other device");
    armConnectTimer();
    return { code: code, fingerprint: localFp, mode: mode };
  }

  async function acceptOffer(code) {
    if (state !== "idle") throw new Error("Engine is not idle (state=" + state + ")");
    var decoded = hbDecodeCode(code);
    if (!decoded.ok) throw new Error(decoded.error);
    if (decoded.kind !== "offer") throw new Error("That is an answer code, not an offer. Paste the offer from the other device.");
    mode = decoded.mode;
    role = "answerer";
    sessionId = decoded.payload.id || sessionId;
    pendingCandidates = [];
    try {
      pc = makePeer();
    } catch (e) {
      finishFail("Could not create RTCPeerConnection: " + (e && e.message ? e.message : String(e)));
      throw e;
    }
    pc.ondatachannel = function (event) {
      wireChannel(event.channel);
    };
    setState("answering", "Reading the offer");
    log("info", "Accepted offer from '" + decoded.payload.label + "' (mode=" + mode + ")");
    await pc.setRemoteDescription({ type: "offer", sdp: decoded.payload.sdp });
    remoteFp = hbSdpFingerprint(decoded.payload.sdp);
    remoteLabel = decoded.payload.label;
    emit("remote", { label: remoteLabel, fingerprint: remoteFp, mode: mode });

    var answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    setState("gathering", "Waiting for ICE gathering");
    await waitForGathering(pc);
    var outCode = exportCode("answer");
    setState("answering", "Answer ready; send it back");
    armConnectTimer();
    return { code: outCode, fingerprint: localFp, remoteFingerprint: remoteFp, mode: mode, remoteLabel: remoteLabel };
  }

  async function acceptAnswer(code) {
    if (role !== "offerer") throw new Error("This device did not create an offer, so it cannot accept an answer.");
    if (!pc) throw new Error("No active peer connection.");
    var decoded = hbDecodeCode(code);
    if (!decoded.ok) throw new Error(decoded.error);
    if (decoded.kind !== "answer") throw new Error("That is an offer code. Use 'Accept offer' instead.");
    if (decoded.mode !== mode) {
      log("warn", "Answer says mode=" + decoded.mode + " but this session is mode=" + mode);
    }
    setState("connecting", "Applying the answer");
    log("info", "Accepted answer from '" + decoded.payload.label + "'");
    await pc.setRemoteDescription({ type: "answer", sdp: decoded.payload.sdp });
    remoteFp = hbSdpFingerprint(decoded.payload.sdp);
    remoteLabel = decoded.payload.label;
    emit("remote", { label: remoteLabel, fingerprint: remoteFp, mode: mode });
    armConnectTimer();
    emit("fingerprints", { local: localFp, remote: remoteFp });
    return { remoteFingerprint: remoteFp, remoteLabel: remoteLabel };
  }

  function sendText(text) {
    var value = String(text == null ? "" : text);
    if (!value.length) throw new Error("Message is empty.");
    if (hbUtf8Bytes(value).length > HB_MAX_TEXT) {
      throw new Error("Message is larger than the " + Math.round(HB_MAX_TEXT / 1024) + " KB Stage 1 limit.");
    }
    if (!channel || channel.readyState !== "open") throw new Error("Not connected yet - wait until the status reads Connected.");
    var id = "m" + String(++messageSeq);
    var checksum = sha(value);
    var frame = JSON.stringify({ t: "msg", v: HB_CODE_VERSION, id: id, ts: now(), sha: checksum, text: value });
    channel.send(frame);
    sentCount += 1;
    emit("message", {
      direction: "out",
      id: id,
      text: value,
      sha: checksum,
      verified: true,
      sentAt: now(),
      bytes: hbUtf8Bytes(value).length,
    });
    return { id: id, sha: checksum };
  }

  function bye() {
    try {
      if (channel && channel.readyState === "open") channel.send(JSON.stringify({ t: "bye", ts: now() }));
    } catch (e) {}
  }

  function close(reason) {
    if (state === "closed" || state === "failed") {
      hardClose(reason || closedReason || "closed");
      return;
    }
    bye();
    log("info", "Session closed locally" + (reason ? ": " + reason : ""));
    setState("closed", reason || "Closed by this device");
    emit("closed", { reason: reason || "Closed by this device", byPeer: false });
    hardClose(reason || "closed by this device");
  }

  async function refreshStats() {
    if (!pc) return lastStats;
    try {
      var report = await pc.getStats();
      var dtlsState = null;
      var dtlsCipher = null;
      var pair = null;
      var candidates = {};
      report.forEach(function (entry) {
        if (!entry || !entry.type) return;
        if (entry.type === "transport") {
          if (entry.dtlsState) dtlsState = String(entry.dtlsState);
          if (entry.dtlsCipher) dtlsCipher = String(entry.dtlsCipher);
        }
        if (entry.type === "local-candidate" || entry.type === "remote-candidate" || entry.type === "candidate") {
          candidates[String(entry.id)] = entry;
        }
      });
      report.forEach(function (entry) {
        if (!entry || entry.type !== "candidate-pair") return;
        if (pair) return;
        if (entry.state !== "succeeded" && entry.nominated !== true) return;
        pair = entry;
      });
      function candidateType(id, fallbackKey, fallbackType) {
        var found = candidates[String(id)];
        if (found && found.candidateType) return String(found.candidateType);
        if (found && found.type === "candidate" && found.candidateType) return String(found.candidateType);
        if (pair && pair[fallbackKey]) return String(pair[fallbackKey]);
        return fallbackType || null;
      }
      lastStats = {
        dtlsState: dtlsState,
        dtlsCipher: dtlsCipher,
        candidatePair: pair
          ? {
              state: pair.state ? String(pair.state) : null,
              localType: candidateType(pair.localCandidateId, "localCandidateType", null),
              remoteType: candidateType(pair.remoteCandidateId, "remoteCandidateType", null),
            }
          : null,
        sentCount: sentCount,
        recvCount: recvCount,
      };
      emit("stats", lastStats);
    } catch (e) {
      log("warn", "getStats unavailable: " + (e && e.message ? e.message : String(e)));
      lastStats = lastStats || { dtlsState: null, dtlsCipher: null, candidatePair: null, sentCount: sentCount, recvCount: recvCount };
    }
    return lastStats;
  }

  function snapshot() {
    return {
      v: HB_CODE_VERSION,
      sessionId: sessionId,
      label: label,
      role: role,
      state: state,
      mode: mode,
      stunUrl: mode === "stun" ? stunUrl : null,
      localFingerprint: localFp,
      remoteFingerprint: remoteFp,
      remoteLabel: remoteLabel,
      channelState: channel ? channel.readyState : null,
      iceConnectionState: pc ? pc.iceConnectionState : null,
      connectionState: pc ? pc.connectionState : null,
      sentCount: sentCount,
      recvCount: recvCount,
      stats: lastStats,
      closedReason: closedReason,
      handledTypes: handledTypes.slice(),
    };
  }

  return {
    startOffer: startOffer,
    acceptOffer: acceptOffer,
    acceptAnswer: acceptAnswer,
    sendText: sendText,
    close: close,
    refreshStats: refreshStats,
    snapshot: snapshot,
    get state() { return state; },
    get mode() { return mode; },
    get role() { return role; },
  };
}
