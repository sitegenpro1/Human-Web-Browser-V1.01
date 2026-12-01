/**
 * Stage 0 probe engine tests (desktop, no browser).
 *
 * Extracts the probe engine out of components/bridge/WebRtcProbe.html and runs
 * it against a mock WebRTC implementation. This proves the engine's own logic
 * (step ordering, signalling exchange, exact-payload verification, verdict
 * computation, failure diagnostics, teardown) before any device run.
 *
 * It does NOT prove Android WebView behaviour. Only the phone can do that.
 *
 * Run: node artifacts/mobile/components/bridge/__tests__/probeEngine.test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML_PATH = path.resolve(HERE, "..", "WebRtcProbe.html");

const START = "/* ==HB-PROBE-ENGINE-START== */";
const END = "/* ==HB-PROBE-ENGINE-END== */";

function loadEngine() {
  const html = fs.readFileSync(HTML_PATH, "utf8").replace(/\r\n/g, "\n");
  const from = html.indexOf(START);
  const to = html.indexOf(END);
  if (from === -1 || to === -1 || to <= from) {
    throw new Error("probe engine markers missing from WebRtcProbe.html");
  }
  const source = html.slice(from + START.length, to);
  // eslint-disable-next-line no-new-func
  const factory = new Function(source + "\nreturn runHumanBridgeProbe;");
  return factory();
}

/** A minimal, deterministic stand-in for two linked RTCPeerConnections. */
function makeMockRtc(options = {}) {
  const opts = {
    openChannel: true,
    mutateMessage: false,
    dropMessage: false,
    reportStats: true,
    answerError: null,
    ...options,
  };

  const state = { peers: [], channels: [] };
  let seq = 0;
  const fingerprints = ["AA:BB:CC:DD:EE:FF:00:11", "11:22:33:44:55:66:77:88"];

  function Chan(label, id) {
    this.label = label;
    this.id = id;
    this.readyState = "connecting";
    this.binaryType = "blob";
    this.onmessage = null;
    this.onerror = null;
    this.onopen = null;
  }
  Chan.prototype.send = function (data) {
    const self = this;
    if (self.readyState !== "open") throw new Error("InvalidStateError: channel not open");
    const peer = state.channels.find((c) => c !== self);
    setImmediate(() => {
      if (!peer || peer.readyState !== "open") return;
      let payload = data;
      if (typeof data === "string") {
        if (opts.mutateMessage) payload = data + "_TAMPERED";
        if (opts.dropMessage) return;
      }
      if (peer.onmessage) peer.onmessage({ data: payload });
    });
  };
  Chan.prototype.close = function () {
    this.readyState = "closed";
  };

  function Peer(index) {
    this.index = index;
    this.connectionState = "new";
    this.iceConnectionState = "new";
    this.localDescription = null;
    this.remoteDescription = null;
    this.onicecandidate = null;
    this.ondatachannel = null;
    this._pending = [];
    state.peers.push(this);
  }

  Peer.prototype._emitCandidates = function (count) {
    const self = this;
    for (let i = 0; i < count; i++) {
      const candidate = {
        candidate: "candidate:" + seq + " 1 udp 2122260223 192.168.1." + (10 + self.index) + " 4" + self.index + "000 typ host",
        sdpMid: "0",
        sdpMLineIndex: 0,
      };
      seq += 1;
      if (self.onicecandidate) self.onicecandidate({ candidate });
    }
    if (self.onicecandidate) self.onicecandidate({ candidate: null });
  };

  Peer.prototype.createDataChannel = function (label, config) {
    const channel = new Chan(label, state.channels.length);
    state.channels.push(channel);
    this._ownChannel = channel;
    return channel;
  };

  Peer.prototype.createOffer = function () {
    const self = this;
    return Promise.resolve({
      type: "offer",
      sdp:
        "v=0\r\n" +
        "o=- 1 2 IN IP4 127.0.0.1\r\n" +
        "s=-\r\n" +
        "t=0 0\r\n" +
        "a=group:BUNDLE 0\r\n" +
        "a=fingerprint:sha-256 " + fingerprints[0] + "\r\n" +
        "a=setup:actpass\r\n" +
        "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n" +
        "a=sctp-port:5000\r\n" +
        "a=max-message-size:262144\r\n",
    });
  };

  Peer.prototype.createAnswer = function () {
    if (opts.answerError) return Promise.reject(new Error(opts.answerError));
    return Promise.resolve({
      type: "answer",
      sdp:
        "v=0\r\n" +
        "o=- 3 4 IN IP4 127.0.0.1\r\n" +
        "s=-\r\n" +
        "t=0 0\r\n" +
        "a=group:BUNDLE 0\r\n" +
        "a=fingerprint:sha-256 " + fingerprints[1] + "\r\n" +
        "a=setup:active\r\n" +
        "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n" +
        "a=sctp-port:5000\r\n" +
        "a=max-message-size:262144\r\n",
    });
  };

  Peer.prototype.setLocalDescription = function (description) {
    this.localDescription = description;
    return Promise.resolve();
  };

  Peer.prototype.setRemoteDescription = function (description) {
    this.remoteDescription = description;
    const self = this;
    const other = state.peers.find((p) => p !== self) || null;
    setImmediate(() => {
      self._emitCandidates(2);
      if (!other) return;
      // Both sides agree the transport is up.
      self.connectionState = "connected";
      self.iceConnectionState = "connected";
      other.connectionState = "connected";
      other.iceConnectionState = "connected";
      if (!opts.openChannel) return;
      const remoteChannel = other._ownChannel;
      if (remoteChannel && self.ondatachannel) {
        const incoming = new Chan(remoteChannel.label, remoteChannel.id);
        state.channels.push(incoming);
        self._incoming = incoming;
        remoteChannel.readyState = "open";
        incoming.readyState = "open";
        self.ondatachannel({ channel: incoming });
      }
    });
    return Promise.resolve();
  };

  Peer.prototype.addIceCandidate = function (candidate) {
    this._pending.push(candidate);
    return Promise.resolve();
  };

  Peer.prototype.getStats = function () {
    if (!opts.reportStats) return Promise.reject(new Error("getStats unsupported"));
    const entries = new Map();
    entries.set("transport", {
      id: "transport",
      type: "transport",
      dtlsState: "connected",
      dtlsCipher: "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256",
      iceState: "connected",
    });
    entries.set("pair", {
      id: "pair",
      type: "candidate-pair",
      state: "succeeded",
      nominated: true,
      localCandidateType: "host",
      remoteCandidateType: "host",
    });
    entries.set("channel", {
      id: "channel",
      type: "data-channel",
      label: "human-bridge-probe",
      state: "open",
      messagesSent: 2,
      messagesReceived: 2,
    });
    entries.forEach = Map.prototype.forEach.bind(entries);
    return Promise.resolve(entries);
  };

  Peer.prototype.close = function () {
    this.connectionState = "closed";
  };

  function Recorder() {
    const log = [];
    const self = this;
    this.log = log;
    this.emit = (event) => log.push(event);
    this.steps = () => log.filter((e) => e.type === "step").map((e) => e.step);
    this.command = (factory) => factory((index, config) => new Peer(index));
  }

  // The engine calls `factory(config)`. Hand it a callback that builds peers.
  function factoryImpl(config) {
    const index = state.peers.length;
    const peer = new Peer(index);
    state.lastConfig = config;
    return peer;
  }

  const recorder = new Recorder();
  return { recorder, factoryImpl, opts, state };
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function findStep(steps, id) {
  return steps.find((s) => s.id === id) || null;
}

test("happy path: all gating steps PASS and the exact message arrives", async () => {
  const mock = makeMockRtc();
  const engine = loadEngine();
  const result = await engine({ factory: mock.factoryImpl, timeoutMs: 2000, emit: mock.recorder.emit });

  assert.equal(result.ok, true, "expected probe to pass: " + JSON.stringify(result.failedSteps));
  assert.equal(result.receivedText, "HUMAN_BRIDGE_TEST");

  const steps = mock.recorder.steps();
  for (const id of ["api-rtc", "pc-create", "api-surface", "dc-create", "negotiate", "ice-connect", "dc-open", "send-text", "recv-text", "roundtrip", "teardown"]) {
    const step = findStep(steps, id);
    assert.ok(step, "missing step " + id);
    assert.equal(step.status, "PASS", id + " should PASS but was " + step.status + " :: " + step.detail);
  }

  const dtls = findStep(steps, "dtls");
  assert.ok(dtls, "missing dtls step");
  assert.equal(dtls.status, "PASS", "dtls should PASS, got " + dtls.status + " :: " + dtls.detail);
  assert.match(dtls.detail, /TLS_ECDHE/);

  assert.equal(result.diagnostics.fingerprints.peerA.algorithm, "sha-256");
  assert.equal(result.diagnostics.fingerprints.peerB.algorithm, "sha-256");
  assert.notEqual(result.diagnostics.fingerprints.peerA.value, result.diagnostics.fingerprints.peerB.value);
  assert.equal(result.diagnostics.candidatePair.localType, "host");
  assert.equal(result.diagnostics.candidatePair.remoteType, "host");
  assert.equal(result.receivedBinaryBytes, 256);
});

test("no RTCPeerConnection: gate closes at api-rtc, nothing else runs", async () => {
  const mock = makeMockRtc();
  const engine = loadEngine();
  const result = await engine({ factory: undefined, timeoutMs: 500, emit: mock.recorder.emit });

  assert.equal(result.ok, false);
  assert.deepEqual(result.failedSteps, ["api-rtc"]);
  assert.equal(mock.recorder.steps().length, 1);
  assert.match(result.diagnostics.errors[0], /undefined/);
});

test("datachannel never opens: fails at dc-open with readable diagnostics", async () => {
  const mock = makeMockRtc({ openChannel: false });
  const engine = loadEngine();
  const result = await engine({ factory: mock.factoryImpl, timeoutMs: 300, emit: mock.recorder.emit });

  assert.equal(result.ok, false);
  assert.deepEqual(result.failedSteps, ["dc-open"]);
  const step = findStep(mock.recorder.steps(), "dc-open");
  assert.match(step.detail, /timeout/);
  assert.equal(result.receivedText, null);
});

test("tampered payload: exact-string check fails at recv-text", async () => {
  const mock = makeMockRtc({ mutateMessage: true });
  const engine = loadEngine();
  const result = await engine({ factory: mock.factoryImpl, timeoutMs: 200, emit: mock.recorder.emit });

  assert.equal(result.ok, false);
  assert.ok(result.failedSteps.includes("recv-text"));
  assert.notEqual(result.receivedText, "HUMAN_BRIDGE_TEST");
});

test("dropped payload: recv-text fails, send-text still passes", async () => {
  const mock = makeMockRtc({ dropMessage: true });
  const engine = loadEngine();
  const result = await engine({ factory: mock.factoryImpl, timeoutMs: 200, emit: mock.recorder.emit });

  assert.equal(result.ok, false);
  const steps = mock.recorder.steps();
  assert.equal(findStep(steps, "send-text").status, "PASS");
  assert.equal(findStep(steps, "recv-text").status, "FAIL");
});

test("answer failure: negotiate fails, later steps do not run", async () => {
  const mock = makeMockRtc({ answerError: "OperationError: no common codec" });
  const engine = loadEngine();
  const result = await engine({ factory: mock.factoryImpl, timeoutMs: 300, emit: mock.recorder.emit });

  assert.equal(result.ok, false);
  assert.deepEqual(result.failedSteps, ["negotiate"]);
  const ids = mock.recorder.steps().map((s) => s.id);
  assert.ok(!ids.includes("recv-text"));
});

test("missing getStats: probe still passes, DTLS degrades to INFO", async () => {
  const mock = makeMockRtc({ reportStats: false });
  const engine = loadEngine();
  const result = await engine({ factory: mock.factoryImpl, timeoutMs: 2000, emit: mock.recorder.emit });

  assert.equal(result.ok, true, "getStats must not be able to fail the gate");
  const dtls = findStep(mock.recorder.steps(), "dtls");
  assert.notEqual(dtls.status, "FAIL", "missing stats must never fail the DTLS gate");
  assert.match(dtls.detail, /a=fingerprint/);
  assert.match(dtls.detail, /did not report transport cipher stats/);
  assert.ok(result.diagnostics.warnings.some((w) => /getStats/.test(w)), "getStats failure must be surfaced as a warning");
});

test("probe emits step and log events in order, and reports duration", async () => {
  const mock = makeMockRtc();
  const engine = loadEngine();
  const result = await engine({ factory: mock.factoryImpl, timeoutMs: 2000, emit: mock.recorder.emit });

  const events = mock.recorder.log;
  assert.ok(events.length > 10);
  assert.ok(events.some((e) => e.type === "log"));
  assert.ok(events.every((e) => e.type === "step" || e.type === "log" || e.type === "data"));
  assert.equal(typeof result.durationMs, "number");
  assert.ok(result.durationMs >= 0);
});

test("iceServers stay empty: stage 0 never touches STUN or TURN", async () => {
  const mock = makeMockRtc();
  const engine = loadEngine();
  await engine({ factory: mock.factoryImpl, timeoutMs: 2000, emit: mock.recorder.emit });
  assert.equal(mock.state.lastConfig.iceServers.length, 0);
});

test("verdict is FAIL whenever any gating step fails", async () => {
  const mock = makeMockRtc({ openChannel: false });
  const engine = loadEngine();
  const result = await engine({ factory: mock.factoryImpl, timeoutMs: 200, emit: mock.recorder.emit });
  assert.equal(result.verdict, "FAIL");
  assert.equal(result.completed, true);
});

let passed = 0;
const failures = [];
for (const t of tests) {
  try {
    await t.fn();
    passed += 1;
    console.log("PASS  " + t.name);
  } catch (error) {
    failures.push({ name: t.name, error });
    console.log("FAIL  " + t.name + "\n      " + (error && error.message ? error.message : String(error)));
  }
}

console.log("\n" + passed + "/" + tests.length + " probe-engine tests passed");
if (failures.length > 0) process.exit(1);
