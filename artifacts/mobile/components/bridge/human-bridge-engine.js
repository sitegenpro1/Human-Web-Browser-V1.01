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

/* --------------------------- file transfer --------------------------- */

/**
 * File transfer rides the SAME encrypted DataChannel as text. There is no new
 * transport, no new trust decision and no server: a file is just more frames on
 * a channel whose DTLS encryption and fingerprint verification already passed.
 *
 * Wire format (all control frames are JSON, chunks are binary):
 *
 *   { t:"file-offer", id, name, size, mime, sha, chunks }
 *   { t:"file-accept", id } | { t:"file-reject", id, reason }
 *   { t:"file-chunk", id, seq, bytes }        // binary frame: 1-byte header + JSON meta
 *   { t:"file-done", id }
 *   { t:"file-ack", id, sha, ok }             // receiver confirms whole-file hash
 *   { t:"file-cancel", id, reason }
 *
 * Chunk framing: a binary frame is
 *   [u8 type=0x46][u8 idLen][id ascii][u32 chunkIndex][payload...]
 * so no base64 expansion is needed for the bulk bytes (base64 would cost 33%
 * more bandwidth and a full string copy per chunk), and the transfer id travels
 * with every byte so concurrent transfers can never cross-contaminate.
 */

var HB_FILE_CHUNK = 16 * 1024; // bytes of payload per binary frame
var HB_FILE_MAX = 512 * 1024 * 1024; // refuse absurd single files
var HB_FILE_WINDOW = 16; // chunks in flight before we wait for a receipt
var HB_BIN_TYPE_FILE_CHUNK = 0x46;

function hbBytesToBase64(bytes) {
  var ascii = "";
  for (var i = 0; i < bytes.length; i++) ascii += String.fromCharCode(bytes[i]);
  return hbBtoa(ascii);
}

function hbBase64ToBytes(b64) {
  var ascii = hbAtob ? hbAtob(String(b64 || "")) : "";
  var out = new Array(ascii.length);
  for (var i = 0; i < ascii.length; i++) out[i] = ascii.charCodeAt(i) & 0xff;
  return out;
}

/** SHA-256 over raw bytes (not UTF-8 text), so a file hash is byte-exact. */
function hbSha256RawBytes(bytes) {
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  // Accept Uint8Array, ArrayBuffer or a plain array. Normalise to a plain array
  // because the padding below uses push(); a Uint8Array has no push and would
  // throw, and its fixed length would clip the padding anyway.
  var msg = [];
  if (bytes && typeof bytes.length === "number") {
    for (var m = 0; m < bytes.length; m++) msg.push(bytes[m] & 0xff);
  } else if (bytes && typeof bytes.byteLength === "number") {
    var view = new Uint8Array(bytes);
    for (var m2 = 0; m2 < view.length; m2++) msg.push(view[m2]);
  }
  var msgLen = msg.length;
  var bitLenHi = Math.floor((msgLen * 8) / 0x100000000);
  var bitLenLo = (msgLen * 8) >>> 0;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0x00);
  msg.push((bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff, (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff);
  msg.push((bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff, (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff);
  var W = new Array(64);
  for (var offset = 0; offset < msg.length; offset += 64) {
    for (var t = 0; t < 16; t++) {
      W[t] = (msg[offset + t * 4] << 24) | (msg[offset + t * 4 + 1] << 16) | (msg[offset + t * 4 + 2] << 8) | msg[offset + t * 4 + 3];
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
  for (var k = 0; k < 8; k++) hex += ("00000000" + (H[k] >>> 0).toString(16)).slice(-8);
  return hex;
}

/** Public helper so callers can hash a file before offering it. */
function hbSha256Bytes(bytes) {
  return hbSha256RawBytes(bytes);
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

  // --- file transfer state -------------------------------------------------
  // outgoing: id -> { id, name, size, mime, sha, bytes, chunkIndex, totalChunks,
  //                   sentBytes, startedAt, lastProgressAt, state }
  // incoming: id -> { id, name, size, mime, expectedSha, parts, received, chunks,
  //                   startedAt, lastProgressAt, state, cancelled }
  var outgoing = {};
  var incoming = {};
  var fileSeq = 0;
  var pumpTimer = null;
  var hooks = {
    onFileStarted: typeof opts.onFileStarted === "function" ? opts.onFileStarted : null,
    onFileChunk: typeof opts.onFileChunk === "function" ? opts.onFileChunk : null,
    onFileComplete: typeof opts.onFileComplete === "function" ? opts.onFileComplete : null,
    readFile: typeof opts.readFile === "function" ? opts.readFile : null,
  };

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
    if (pumpTimer) { clearTimeoutFn(pumpTimer); pumpTimer = null; }
    // Any transfer still in flight dies with the channel; say so rather than
    // leaving a progress row frozen at 40%.
    for (var oid in outgoing) { var o = outgoing[oid]; if (o.state !== "done" && o.state !== "cancelled") { o.state = "failed"; o.error = "session closed"; emitTransfer(o); } }
    for (var iid in incoming) { var i = incoming[iid]; if (i.state !== "done" && i.state !== "rejected") { i.state = "failed"; i.error = "session closed"; emitTransfer(i); } }
    outgoing = {};
    incoming = {};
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
      handleBinary(data);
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
    if (parsed.t === "file-offer") {
      var offerId = String(parsed.id || "");
      var offerName = String(parsed.name || "file");
      var offerSize = typeof parsed.size === "number" ? parsed.size : -1;
      if (!offerId) { log("warn", "Ignored a file offer with no id"); return; }
      if (offerSize < 0 || offerSize > HB_FILE_MAX) {
        try { channel.send(JSON.stringify({ t: "file-reject", v: HB_CODE_VERSION, id: offerId, reason: "size not acceptable" })); } catch (e) {}
        log("warn", "Rejected an oversized file offer");
        return;
      }
      if (/[\\/\u0000]/.test(offerName) || offerName === "." || offerName === "..") {
        try { channel.send(JSON.stringify({ t: "file-reject", v: HB_CODE_VERSION, id: offerId, reason: "invalid name" })); } catch (e) {}
        log("warn", "Rejected a file offer with a path in its name");
        return;
      }
      incoming[offerId] = {
        id: offerId,
        direction: "in",
        name: offerName,
        size: offerSize,
        mime: String(parsed.mime || "application/octet-stream"),
        expectedSha: String(parsed.sha || "").toLowerCase(),
        chunks: typeof parsed.chunks === "number" ? parsed.chunks : 0,
        parts: [],
        received: 0,
        startedAt: now(),
        state: "waiting-accept",
      };
      handledTypes.push("file-offer");
      emitTransfer(incoming[offerId]);
      log("info", "incoming file '" + offerName + "' (" + hbFormatBytes(offerSize) + ") awaiting accept");
      emit("file-offer", { id: offerId, name: offerName, size: offerSize, mime: incoming[offerId].mime });
      return;
    }
    if (parsed.t === "file-accept") {
      var at = outgoing[String(parsed.id || "")];
      if (!at) return;
      at.state = "sending";
      at.startedAt = now();
      emitTransfer(at);
      pumpOutgoing(at);
      startPump();
      return;
    }
    if (parsed.t === "file-reject") {
      var rt = outgoing[String(parsed.id || "")];
      if (!rt) return;
      rt.state = "rejected";
      rt.error = String(parsed.reason || "declined by peer");
      emitTransfer(rt);
      log("warn", "peer rejected '" + rt.name + "': " + rt.error);
      return;
    }
    if (parsed.t === "file-cancel") {
      var ct = outgoing[String(parsed.id || "")] || incoming[String(parsed.id || "")];
      if (!ct) return;
      ct.state = "cancelled";
      ct.cancelled = true;
      ct.error = String(parsed.reason || "cancelled by peer");
      emitTransfer(ct);
      log("warn", "peer cancelled '" + ct.name + "'");
      // Keep the incoming record until its chunks stop arriving, but mark it so
      // finishIncoming() can never report a success for a cancelled transfer.
      delete outgoing[ct.id];
      return;
    }
    if (parsed.t === "file-done") {
      var dt = incoming[String(parsed.id || "")];
      if (!dt) return;
      finishIncoming(dt);
      return;
    }
    if (parsed.t === "file-ack") {
      var kt = outgoing[String(parsed.id || "")];
      if (!kt) return;
      if (parsed.ok === true) {
        kt.state = "done";
        kt.sentBytes = kt.size;
        emitTransfer(kt);
        log("info", "'" + kt.name + "' delivered and verified by peer");
        emit("file-complete", { id: kt.id, direction: "out", name: kt.name, size: kt.size, ok: true });
        delete outgoing[kt.id];
      } else {
        failTransfer(kt, "peer reported a hash mismatch");
        delete outgoing[kt.id];
      }
      return;
    }
    log("warn", "Ignored unknown frame type '" + String(parsed.t || "") + "'");
  }

  /** Binary frames carry file chunks only. */
  function handleBinary(data) {
    var buf = null;
    try {
      buf = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer || data);
    } catch (e) {
      log("warn", "Ignored an unreadable binary frame");
      return;
    }
    if (buf.length < 6 || buf[0] !== HB_BIN_TYPE_FILE_CHUNK) {
      log("warn", "Ignored an unknown binary frame");
      return;
    }
    var idLen = buf[1];
    if (idLen <= 0 || buf.length < 2 + idLen + 4) {
      log("warn", "Ignored a truncated file chunk");
      return;
    }
    var idStr = "";
    for (var i = 0; i < idLen; i++) idStr += String.fromCharCode(buf[2 + i]);
    var o = 2 + idLen;
    var chunkIndex = ((buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]) >>> 0;
    var payload = buf.subarray(o + 4);

    // Route by id: bytes can never land in a different transfer's file.
    var target = incoming[idStr];
    if (!target) {
      log("warn", "Dropped a file chunk for unknown transfer '" + idStr + "'");
      return;
    }
    if (target.cancelled || target.state === "cancelled" || target.state === "failed") return;
    if (target.state !== "receiving" && target.state !== "receiving-complete") return;
    if (chunkIndex >= target.chunks && target.chunks > 0) {
      log("warn", "Dropped a chunk beyond the declared count for '" + target.name + "'");
      return;
    }
    if (target.parts[chunkIndex]) return; // duplicate, ignore
    target.parts[chunkIndex] = payload;
    target.received += payload.length;
    target.lastProgressAt = now();
    target.lastBytes = target.received;
    if (target.received > target.size) {
      failTransfer(target, "peer sent more bytes than declared");
      return;
    }
    emitTransfer(target);
    if (target.state === "receiving") {
      var haveAll = true;
      for (var c = 0; c < target.chunks; c++) if (!target.parts[c]) { haveAll = false; break; }
      if (haveAll) target.state = "receiving-complete";
    }
  }

  function finishIncoming(t) {
    if (!t) return;
    if (t.cancelled || t.state === "cancelled") {
      // A cancel raced the remaining chunks. Never emit success for it.
      delete incoming[t.id];
      return;
    }
    var total = 0;
    for (var i = 0; i < t.parts.length; i++) if (t.parts[i]) total += t.parts[i].length;
    if (total !== t.size) {
      t.state = "failed";
      t.error = "incomplete transfer (" + hbFormatBytes(total) + " of " + hbFormatBytes(t.size) + ")";
      emitTransfer(t);
      try { channel.send(JSON.stringify({ t: "file-ack", v: HB_CODE_VERSION, id: t.id, ok: false })); } catch (e) {}
      return;
    }
    var joined = new Uint8Array(t.size);
    var at = 0;
    for (var j = 0; j < t.parts.length; j++) {
      if (!t.parts[j]) continue;
      joined.set(t.parts[j], at);
      at += t.parts[j].length;
    }
    var actual = hbSha256RawBytes(joined);
    var ok = !t.expectedSha || actual === t.expectedSha;
    t.state = ok ? "done" : "failed";
    t.received = t.size;
    if (!ok) t.error = "integrity check failed";
    emitTransfer(t);
    try { channel.send(JSON.stringify({ t: "file-ack", v: HB_CODE_VERSION, id: t.id, sha: actual, ok: ok })); } catch (e) {}
    if (ok) {
      log("info", "received '" + t.name + "' (" + hbFormatBytes(t.size) + "), sha-256 verified");
      emit("file-complete", {
        id: t.id, direction: "in", name: t.name, size: t.size, ok: true,
        bytes: joined, mime: t.mime,
      });
    } else {
      log("error", "integrity check FAILED for incoming file '" + t.name + "'");
      emit("file-complete", { id: t.id, direction: "in", name: t.name, size: t.size, ok: false });
    }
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

  /* -------------------------- file transfer API -------------------------- */

  function transferSnapshot(id) {
    var t = outgoing[id] || incoming[id];
    if (!t) return null;
    var elapsedMs = Math.max(1, now() - t.startedAt);
    var moved = t.direction === "out" ? t.sentBytes : t.received;
    return {
      id: t.id,
      direction: t.direction,
      name: t.name,
      size: t.size,
      mime: t.mime || null,
      bytes: moved,
      percent: t.size > 0 ? Math.min(100, Math.round((moved / t.size) * 1000) / 10) : 0,
      speed: Math.round(moved / (elapsedMs / 1000)),
      etaMs: t.size > moved && moved > 0 ? Math.round((t.size - moved) / (moved / elapsedMs)) : null,
      state: t.state,
      error: t.error || null,
    };
  }

  function emitTransfer(t) {
    emit("transfer", transferSnapshot(t.id) || { id: t.id, state: t.state });
  }

  function failTransfer(t, reason) {
    if (!t || t.state === "done" || t.state === "cancelled" || t.state === "failed") return;
    t.state = "failed";
    t.error = String(reason || "transfer failed");
    emitTransfer(t);
    log("error", "file '" + t.name + "' failed: " + t.error);
  }

  /**
   * Offers a file. `source` is { name, size, mime, bytes } with bytes already in
   * memory as a Uint8Array. Hash is computed locally before offering so the
   * receiver can verify the reassembled bytes.
   */
  function offerFile(source) {
    if (!channel || channel.readyState !== "open") throw new Error("Not connected - connect before sending a file.");
    if (!source || typeof source !== "object") throw new Error("No file given.");
    var bytes = source.bytes;
    if (!bytes && source.path) {
      if (!hooks.readFile) throw new Error("This host cannot read files from a path.");
      bytes = hooks.readFile(source.path);
    }
    if (!bytes) throw new Error("File has no readable content.");
    var size = bytes.length;
    if (size <= 0) throw new Error("File is empty.");
    if (size > HB_FILE_MAX) throw new Error("File is larger than the " + Math.round(HB_FILE_MAX / (1024 * 1024)) + " MB limit.");

    var name = String(source.name || "file");
    if (/[\\/\u0000]/.test(name) || name === "." || name === "..") throw new Error("Invalid file name.");

    var id = "f" + String(++fileSeq);
    var hash = hbSha256RawBytes(bytes);
    var totalChunks = Math.ceil(size / HB_FILE_CHUNK);

    var t = {
      id: id,
      direction: "out",
      name: name,
      size: size,
      mime: String(source.mime || "application/octet-stream"),
      sha: hash,
      bytes: bytes,
      chunkIndex: 0,
      totalChunks: totalChunks,
      sentBytes: 0,
      startedAt: now(),
      lastProgressAt: now(),
      lastBytes: 0,
      state: "waiting-accept",
    };
    outgoing[id] = t;

    channel.send(JSON.stringify({
      t: "file-offer", v: HB_CODE_VERSION, id: id, name: name, size: size,
      mime: t.mime, sha: hash, chunks: totalChunks,
    }));
    emitTransfer(t);
    log("info", "offered '" + name + "' (" + hbFormatBytes(size) + ", " + String(totalChunks) + " chunks)");
    return transferSnapshot(id);
  }

  function acceptFile(id) {
    var t = incoming[id];
    if (!t) throw new Error("Unknown incoming transfer.");
    if (t.state !== "waiting-accept") return transferSnapshot(id);
    t.state = "receiving";
    t.startedAt = now();
    channel.send(JSON.stringify({ t: "file-accept", v: HB_CODE_VERSION, id: id }));
    emitTransfer(t);
    return transferSnapshot(id);
  }

  function rejectFile(id, reason) {
    var t = incoming[id];
    if (!t) return null;
    t.state = "rejected";
    try { channel.send(JSON.stringify({ t: "file-reject", v: HB_CODE_VERSION, id: id, reason: String(reason || "declined") })); } catch (e) {}
    emitTransfer(t);
    return transferSnapshot(id);
  }

  function cancelTransfer(id) {
    var t = outgoing[id] || incoming[id];
    if (!t) return null;
    t.state = "cancelled";
    t.cancelled = true;
    try { channel.send(JSON.stringify({ t: "file-cancel", v: HB_CODE_VERSION, id: id, reason: "cancelled" })); } catch (e) {}
    emitTransfer(t);
    // Outgoing bytes stop immediately. Incoming stays on record (marked
    // cancelled) so late chunks can be absorbed instead of resurrecting it.
    delete outgoing[id];
    return { id: id, cancelled: true };
  }

  /**
   * Pushes chunks while the transport's send buffer is below the window.
   * `channel.bufferedAmount` is the real backpressure signal: it is what the
   * DataChannel has queued but not yet put on the wire. We stop feeding when it
   * grows, and the pump timer resumes when it drains, so a slow link throttles
   * itself instead of building an unbounded queue in memory.
   */
  function pumpOutgoing(t) {
    if (!t || t.state !== "sending") return;
    if (!channel || channel.readyState !== "open") { failTransfer(t, "connection closed"); return; }
    var highWater = HB_FILE_CHUNK * HB_FILE_WINDOW;
    while (t.chunkIndex < t.totalChunks) {
      if (typeof channel.bufferedAmount === "number" && channel.bufferedAmount > highWater) break;
      var start = t.chunkIndex * HB_FILE_CHUNK;
      var end = Math.min(start + HB_FILE_CHUNK, t.size);
      var slice = t.bytes.subarray ? t.bytes.subarray(start, end) : t.bytes.slice(start, end);
      try {
        channel.send(hbEncodeChunkFrame(t.id, t.chunkIndex, slice));
      } catch (e) {
        failTransfer(t, "send failed: " + (e && e.message ? e.message : String(e)));
        return;
      }
      t.chunkIndex += 1;
      t.sentBytes = Math.min(t.size, t.sentBytes + slice.length);
      t.lastProgressAt = now();
      t.lastBytes = t.sentBytes;
      emitTransfer(t);
    }
    if (t.chunkIndex >= t.totalChunks && !t.doneSent) {
      t.doneSent = true;
      try { channel.send(JSON.stringify({ t: "file-done", v: HB_CODE_VERSION, id: t.id })); } catch (e) {}
      // Do not declare success yet: the receiver verifies the hash and acks.
      t.state = "verifying";
      emitTransfer(t);
    }
  }

  function hbEncodeChunkFrame(id, chunkIndex, payload) {
    // [u8 type][u8 idLen][id bytes ascii][u32 chunkIndex][payload...]
    // The transfer id is inside every chunk on purpose: with no id, two
    // concurrent transfers could interleave and a byte would land in the wrong
    // file. The id is a short ascii token ("f1"), so this costs a few bytes.
    var idBytes = String(id);
    var head = 2 + idBytes.length + 4;
    var out = new Uint8Array(head + payload.length);
    out[0] = HB_BIN_TYPE_FILE_CHUNK;
    out[1] = idBytes.length & 0xff;
    for (var i = 0; i < idBytes.length; i++) out[2 + i] = idBytes.charCodeAt(i) & 0xff;
    var o = 2 + idBytes.length;
    out[o] = (chunkIndex >>> 24) & 0xff;
    out[o + 1] = (chunkIndex >>> 16) & 0xff;
    out[o + 2] = (chunkIndex >>> 8) & 0xff;
    out[o + 3] = chunkIndex & 0xff;
    out.set(payload, head);
    return out.buffer;
  }

  function hbFormatBytes(n) {
    if (n < 1024) return String(n) + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }

  function startPump() {
    if (pumpTimer) return;
    pumpTimer = setTimeoutFn(function tick() {
      pumpTimer = null;
      sweepStalledTransfers();
      var any = false;
      for (var id in outgoing) {
        var t = outgoing[id];
        if (t.state === "sending") { any = true; pumpOutgoing(t); }
      }
      if (any) startPump();
    }, 20);
  }

  /**
   * Request timers. An offer that is never answered, and a transfer whose peer
   * goes silent, must fail loudly instead of hanging at "waiting" forever.
   */
  var HB_FILE_WAIT_ACCEPT_MS = 60 * 1000;
  var HB_FILE_STALL_MS = 45 * 1000;

  function sweepStalledTransfers() {
    var ts = now();
    for (var id in outgoing) {
      var o = outgoing[id];
      if (o.state === "waiting-accept" && ts - o.startedAt > HB_FILE_WAIT_ACCEPT_MS) {
        failTransfer(o, "peer did not accept the file");
        delete outgoing[id];
      } else if ((o.state === "sending" || o.state === "verifying") && ts - (o.lastProgressAt || o.startedAt) > HB_FILE_STALL_MS) {
        failTransfer(o, "transfer stalled");
        delete outgoing[id];
      }
    }
    for (var id2 in incoming) {
      var i = incoming[id2];
      if (i.state === "receiving" && ts - (i.lastProgressAt || i.startedAt) > HB_FILE_STALL_MS) {
        failTransfer(i, "transfer stalled");
        delete incoming[id2];
      }
    }
  }

  return {
    startOffer: startOffer,
    acceptOffer: acceptOffer,
    acceptAnswer: acceptAnswer,
    sendText: sendText,
    offerFile: offerFile,
    acceptFile: acceptFile,
    rejectFile: rejectFile,
    cancelTransfer: cancelTransfer,
    transferSnapshot: transferSnapshot,
    transfers: function () {
      var out = [];
      for (var id in outgoing) out.push(transferSnapshot(id));
      for (var id2 in incoming) out.push(transferSnapshot(id2));
      return out;
    },
    close: close,
    // Test-only: attach a prepared channel so the real receive/send paths run
    // without a live peer connection. Not used by any shipped client.
    __testWire: function (ch) { wireChannel(ch); },
    refreshStats: refreshStats,
    snapshot: snapshot,
    get state() { return state; },
    get mode() { return mode; },
    get role() { return role; },
  };
}
