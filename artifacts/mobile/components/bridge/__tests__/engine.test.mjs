/**
 * HUMAN BRIDGE - Stage 1 engine tests.
 *
 * Loads human-bridge-engine.js and exercises the real logic that both clients
 * share: SHA-256, the offer/answer codec, SDP inspection, and the whole
 * offer -> answer -> open -> text -> close flow against two mock
 * RTCPeerConnection instances wired to each other.
 *
 * This proves the protocol and the engine. It cannot prove Android WebView
 * behaviour: only a phone can do that.
 *
 * Run: node artifacts/mobile/components/bridge/__tests__/engine.test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_PATH = path.resolve(HERE, "..", "human-bridge-engine.js");

const engineSource = fs.readFileSync(ENGINE_PATH, "utf8");
const api = new Function(
  engineSource +
  `
  return {
    hbSha256Hex, hbEncodeCode, hbDecodeCode, hbSdpFingerprint, hbSdpCandidates,
    hbUtf8Bytes, hbShortFingerprint, createHumanBridge,
    HB_CODE_VERSION, HB_MAX_TEXT, HB_STUN_URL_DEFAULT, HB_CODE_PREFIX
  };`
)();

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

/* ----------------------------- mock WebRTC ----------------------------- */

/**
 * Two linked fake peers.
 *   gather: "complete" | "timeout" | "none"
 *   failOnConnect  - describe both peers but never reach "connected"
 *   dtlsReported   - whether getStats() returns transport statistics
 */
function createMockRtc(options = {}) {
  const opts = {
    gather: "complete",
    failOnConnect: false,
    dtlsReported: true,
    ...options,
  };

  const registry = { peers: [], channels: [], lastConfig: null, configs: [] };
  let channelSeq = 0;

  function fingerprintFor(index) {
    const pair = index === 0 ? "AA" : "11";
    const parts = [];
    for (let i = 0; i < 32; i++) parts.push(pair);
    return parts.join(":");
  }

  function candidateLineFor(index) {
    return "a=candidate:" + String(index + 1) +
      " 1 udp 2122260223 192.168.1." + String(10 + index) +
      " 5" + String(index) + "000 typ host generation 0\r\n";
  }

  function baseSdp(kind, index) {
    return [
      "v=0",
      "o=- 4611731400430051336 2 IN IP4 127.0.0.1",
      "s=-",
      "t=0 0",
      "a=group:BUNDLE 0",
      "a=fingerprint:sha-256 " + fingerprintFor(index),
      "a=setup:" + (kind === "offer" ? "actpass" : "active"),
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
      "c=IN IP4 0.0.0.0",
      "a=ice-ufrag:abcd",
      "a=ice-pwd:efghijklmnopqrstuvwx",
      "a=ice-options:trickle",
      "a=sctp-port:5000",
      "a=max-message-size:262144",
    ].join("\r\n") + "\r\n";
  }

  function mateOf(channel) {
    return registry.channels.find(function (candidate) {
      return candidate !== channel && candidate.id === channel.id && candidate.peerIndex !== channel.peerIndex;
    }) || null;
  }

  class Channel {
    constructor(label, peerIndex, id) {
      this.label = label;
      this.peerIndex = peerIndex;
      this.id = id;
      this.readyState = "connecting";
      this.binaryType = "blob";
      this.onmessage = null;
      this.onopen = null;
      this.onclose = null;
      this.onerror = null;
    }

    send(data) {
      if (this.readyState !== "open") throw new Error("InvalidStateError: channel is not open");
      const mate = mateOf(this);
      const copy = String(data);
      setImmediate(function () {
        if (mate && mate.readyState === "open" && typeof mate.onmessage === "function") {
          mate.onmessage({ data: copy });
        }
      });
    }

    close() {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      const self = this;
      setImmediate(function () {
        if (typeof self.onclose === "function") self.onclose({});
      });
    }
  }

  class Peer {
    constructor(index) {
      this.index = index;
      this.connectionState = "new";
      this.iceConnectionState = "new";
      this.iceGatheringState = "new";
      this.localDescription = null;
      this.remoteDescription = null;
      this.onicecandidate = null;
      this.onicegatheringstatechange = null;
      this.onconnectionstatechange = null;
      this.oniceconnectionstatechange = null;
      this.ondatachannel = null;
      this._ownChannel = null;
      this._closed = false;
      this._connected = false;
      registry.peers.push(this);
    }

    createDataChannel(label, config) {
      if (this._closed) throw new Error("InvalidStateError: peer is closed");
      channelSeq += 1;
      const ch = new Channel(label, this.index, channelSeq);
      ch.ordered = !config || config.ordered !== false;
      registry.channels.push(ch);
      this._ownChannel = ch;
      return ch;
    }

    createOffer() {
      return Promise.resolve({ type: "offer", sdp: baseSdp("offer", this.index) });
    }

    createAnswer() {
      return Promise.resolve({ type: "answer", sdp: baseSdp("answer", this.index) });
    }

    setLocalDescription(description) {
      this.localDescription = { type: description.type, sdp: description.sdp };
      const self = this;
      return new Promise(function (resolve) {
        setImmediate(function () {
          if (self._closed) {
            resolve();
            return;
          }
          if (opts.gather === "none") {
            self.iceGatheringState = "complete";
            if (typeof self.onicegatheringstatechange === "function") self.onicegatheringstatechange({});
            resolve();
            return;
          }
          // A browser appends gathered candidates to localDescription.sdp.
          self.localDescription = { type: description.type, sdp: description.sdp + candidateLineFor(self.index) };
          if (typeof self.onicecandidate === "function") {
            self.onicecandidate({
              candidate: {
                candidate: candidateLineFor(self.index).replace("a=", "").replace("\r\n", ""),
                sdpMid: "0",
                sdpMLineIndex: 0,
              },
            });
            self.onicecandidate({ candidate: null });
          }
          if (opts.gather === "complete") {
            self.iceGatheringState = "complete";
            self.iceConnectionState = "checking";
            if (typeof self.onicegatheringstatechange === "function") self.onicegatheringstatechange({});
          }
          resolve();
        });
      });
    }

    setRemoteDescription(description) {
      this.remoteDescription = description;
      const self = this;
      return new Promise(function (resolve) {
        setImmediate(function () {
          if (self._closed) {
            resolve();
            return;
          }
          // The answerer adopts the offerer's channel.
          if (description && description.type === "offer" && !self._ownChannel && typeof self.ondatachannel === "function") {
            const owner = registry.peers.find(function (p) {
              return p !== self && p._ownChannel;
            });
            if (owner) {
              const incoming = new Channel(owner._ownChannel.label, self.index, owner._ownChannel.id);
              registry.channels.push(incoming);
              self.ondatachannel({ channel: incoming });
            }
          }
          connectPair();
          resolve();
        });
      });
    }

    getStats() {
      if (!opts.dtlsReported) return Promise.resolve(new Map());
      resyncStats();
      return Promise.resolve(registry.stats || new Map());
    }

    close() {
      if (this._closed) return;
      this._closed = true;
      this.connectionState = "closed";
      this.iceConnectionState = "closed";
      if (this._ownChannel && this._ownChannel.readyState !== "closed") {
        this._ownChannel.readyState = "closed";
      }
    }
  }

  function resyncStats() {
    const stats = new Map([
      ["transport", { id: "transport", type: "transport", dtlsState: "connected", dtlsCipher: "TLS_AES_128_GCM_SHA256" }],
      ["pair", {
        id: "pair",
        type: "candidate-pair",
        state: "succeeded",
        nominated: true,
        localCandidateType: "host",
        remoteCandidateType: "host",
      }],
    ]);
    registry.stats = stats;
  }

  function connectPair() {
    if (opts.failOnConnect) return;
    if (registry.peers.length < 2) return;
    const ready = registry.peers.every(function (p) {
      return p._closed || (p.localDescription && p.remoteDescription);
    });
    if (!ready) return;

    for (const peer of registry.peers) {
      if (peer._closed || peer._connected) continue;
      peer._connected = true;
      peer.connectionState = "connected";
      peer.iceConnectionState = "connected";
      if (typeof peer.oniceconnectionstatechange === "function") peer.oniceconnectionstatechange({});
      if (typeof peer.onconnectionstatechange === "function") peer.onconnectionstatechange({});
    }

    for (const channel of registry.channels) {
      if (channel.readyState !== "connecting") continue;
      channel.readyState = "open";
      if (typeof channel.onopen === "function") channel.onopen({});
    }
  }

  function factory(config) {
    registry.lastConfig = config;
    registry.configs.push(config);
    return new Peer(registry.peers.length);
  }

  return { factory, registry, opts, baseSdp };
}

/** One engine per device, both speaking to the same mock registry. */
function makeLinkedPair(options = {}) {
  const mock = createMockRtc(options);
  const eventsA = [];
  const eventsB = [];
  const engineA = api.createHumanBridge({
    factory: mock.factory,
    onEvent: (event) => eventsA.push(event),
    label: "Offerer",
    mode: "direct",
    sessionId: "sess-a",
    gatherTimeoutMs: 400,
    connectTimeoutMs: 900,
  });
  const engineB = api.createHumanBridge({
    factory: mock.factory,
    onEvent: (event) => eventsB.push(event),
    label: "Answerer",
    mode: "direct",
    sessionId: "sess-b",
    gatherTimeoutMs: 400,
    connectTimeoutMs: 900,
  });
  return { mock, engineA, engineB, eventsA, eventsB };
}

/** Completes a full pairing and leaves both engines open. */
async function openSession(pair) {
  const offer = await pair.engineA.startOffer("direct");
  const answer = await pair.engineB.acceptOffer(offer.code);
  await pair.engineA.acceptAnswer(answer.code);
  await tick(80);
  return { offer, answer };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function stepOf(events, type) {
  return events.filter((e) => e.type === type);
}

/* --------------------------------- SHA -------------------------------- */

test("SHA-256 matches Node for ASCII, UTF-8, and block boundaries", () => {
  const cases = [
    "",
    "abc",
    "HUMAN_BRIDGE_TEST",
    "héllo — 日本語 ✓ 😀",
    "a".repeat(55),
    "b".repeat(56),
    "c".repeat(64),
    "d".repeat(1000),
  ];
  for (const value of cases) {
    const mine = api.hbSha256Hex(value);
    const ref = crypto.createHash("sha256").update(value, "utf8").digest("hex");
    assert.equal(mine, ref, "vector mismatch for " + JSON.stringify(value.slice(0, 20)));
    assert.equal(mine.length, 64);
  }
});

test("UTF-8 byte counter agrees with Node Buffer length", () => {
  for (const value of ["", "abc", "héllo", "日本語", "😀", "a😀b"]) {
    assert.equal(api.hbUtf8Bytes(value).length, Buffer.byteLength(value, "utf8"), "byte length mismatch: " + value);
  }
});

/* -------------------------------- codec ------------------------------- */

const sampleSdp =
  "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" +
  "a=fingerprint:sha-256 AA:BB\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";

test("code round-trips offer, answer, and both modes", () => {
  for (const kind of ["offer", "answer"]) {
    for (const mode of ["direct", "stun"]) {
      const code = api.hbEncodeCode(kind, mode, { v: 1, id: "sess-1", l: "Ravi's phone ✓", sdp: sampleSdp });
      assert.ok(code.startsWith("HB1."), "code must carry the HB1 prefix");
      assert.equal(code.split(".").length, 5);
      const decoded = api.hbDecodeCode(code);
      assert.equal(decoded.ok, true, "decode failed: " + decoded.error);
      assert.equal(decoded.kind, kind);
      assert.equal(decoded.mode, mode);
      assert.equal(decoded.payload.sdp, sampleSdp, "SDP must survive unchanged");
      assert.equal(decoded.payload.label, "Ravi's phone ✓");
      assert.equal(decoded.payload.id, "sess-1");
    }
  }
});

test("code tolerance: surrounding whitespace and injected newlines are ignored", () => {
  const code = api.hbEncodeCode("offer", "direct", { v: 1, id: "x", l: "PC", sdp: sampleSdp });
  const mangled = "  " + code.slice(0, 40) + "\n" + code.slice(40, 80) + "   \n " + code.slice(80) + "\n";
  const decoded = api.hbDecodeCode(mangled);
  assert.equal(decoded.ok, true, "whitespace should not break a pasted code");
});

test("truncated code is rejected with a checksum error", () => {
  const code = api.hbEncodeCode("offer", "direct", { v: 1, id: "x", l: "PC", sdp: sampleSdp });
  const decoded = api.hbDecodeCode(code.slice(0, code.length - 20));
  assert.equal(decoded.ok, false);
  assert.match(decoded.error, /checksum|5 dot-separated/i);
});

test("altered payload is rejected before it reaches WebRTC", () => {
  const code = api.hbEncodeCode("offer", "direct", { v: 1, id: "x", l: "PC", sdp: sampleSdp });
  const parts = code.split(".");
  const mutated = parts[3].slice(0, 10) + (parts[3][10] === "A" ? "B" : "A") + parts[3].slice(11);
  const decoded = api.hbDecodeCode([parts[0], parts[1], parts[2], mutated, parts[4]].join("."));
  assert.equal(decoded.ok, false);
  assert.match(decoded.error, /checksum mismatch/i);
});

test("wrong prefix, wrong kind, wrong mode, and empty input are rejected", () => {
  const code = api.hbEncodeCode("offer", "direct", { v: 1, id: "x", l: "PC", sdp: sampleSdp });
  const parts = code.split(".");
  assert.equal(api.hbDecodeCode("").ok, false);
  assert.equal(api.hbDecodeCode("hello").ok, false);
  assert.equal(api.hbDecodeCode(["HB9", parts[1], parts[2], parts[3], parts[4]].join(".")).ok, false);
  assert.equal(api.hbDecodeCode([parts[0], "Z", parts[2], parts[3], parts[4]].join(".")).ok, false);
  assert.equal(api.hbDecodeCode([parts[0], parts[1], "Q", parts[3], parts[4]].join(".")).ok, false);
});

test("non-SDP payload is rejected even with a valid checksum", () => {
  const code = api.hbEncodeCode("offer", "direct", { v: 1, id: "x", l: "PC", sdp: "not an sdp at all" });
  const decoded = api.hbDecodeCode(code);
  assert.equal(decoded.ok, false);
  assert.match(decoded.error, /valid SDP/);
});

test("unsupported payload version is rejected", () => {
  const code = api.hbEncodeCode("offer", "direct", { v: 99, id: "x", l: "PC", sdp: sampleSdp });
  const decoded = api.hbDecodeCode(code);
  assert.equal(decoded.ok, false);
  assert.match(decoded.error, /version/i);
});

/* ----------------------------- SDP helpers ---------------------------- */

test("fingerprint and candidate parsing read real-shaped SDP", () => {
  const sdp = [
    "v=0",
    "a=fingerprint:sha-256 AB:CD:EF:01:23:45:67:89",
    "a=candidate:1 1 udp 2122260223 192.168.1.10 51000 typ host generation 0",
    "a=candidate:2 1 udp 1686052607 203.0.113.9 51001 typ srflx raddr 192.168.1.10 rport 51000",
    "a=candidate:3 1 udp 41885439 198.51.100.7 60000 typ relay raddr 0.0.0.0 rport 0",
    "a=candidate:4 1 udp 2122260223 8f3a-2b1c.local 51002 typ host generation 0",
  ].join("\r\n");

  const fp = api.hbSdpFingerprint(sdp);
  assert.equal(fp.algorithm, "sha-256");
  assert.equal(fp.value, "ab:cd:ef:01:23:45:67:89");

  const cands = api.hbSdpCandidates(sdp);
  assert.equal(cands.count, 4);
  assert.equal(cands.host, 2);
  assert.equal(cands.srflx, 1);
  assert.equal(cands.relay, 1);
  assert.equal(cands.mdns, 1);
});

test("candidate-free SDP is flagged, not silently accepted", async () => {
  const bare = "v=0\r\na=fingerprint:sha-256 AA:BB\r\n";
  const mock = createMockRtc({ gather: "none" });
  const events = [];
  const engine = api.createHumanBridge({
    factory: (config) => {
      const peer = mock.factory(config);
      const originalSet = peer.setLocalDescription.bind(peer);
      peer.setLocalDescription = (description) => originalSet(Object.assign({}, description, { sdp: bare }));
      peer.createOffer = () => Promise.resolve({ type: "offer", sdp: bare });
      return peer;
    },
    onEvent: (event) => events.push(event),
    label: "P",
    gatherTimeoutMs: 80,
  });
  await engine.startOffer("direct");
  const warnings = stepOf(events, "log").filter((e) => e.level === "warn");
  assert.ok(warnings.some((w) => /No ICE candidates/.test(w.message)), "a candidate-free SDP must warn");
});

/* --------------------------- end-to-end flow -------------------------- */

test("offer -> answer -> open -> text both ways -> close", async () => {
  const pair = makeLinkedPair();
  const { engineA, engineB, eventsA, eventsB } = pair;

  const offer = await engineA.startOffer("direct");
  assert.ok(offer.code.startsWith("HB1.O.D."), "offer code should be offer+direct: " + offer.code.slice(0, 12));

  const answer = await engineB.acceptOffer(offer.code);
  assert.ok(answer.code.startsWith("HB1.A.D."), "answer code should be answer+direct");

  await engineA.acceptAnswer(answer.code);
  await tick(120);

  assert.equal(engineA.state, "open", "offerer should be open, was " + engineA.state);
  assert.equal(engineB.state, "open", "answerer should be open, was " + engineB.state);

  const sent = engineA.sendText("hello from the phone");
  assert.equal(sent.sha, api.hbSha256Hex("hello from the phone"));

  await tick(60);
  const received = stepOf(eventsB, "message").filter((e) => e.direction === "in");
  assert.equal(received.length, 1, "answerer should see exactly one inbound message");
  assert.equal(received[0].text, "hello from the phone");
  assert.equal(received[0].verified, true, "receiver must verify the SHA-256");
  assert.equal(received[0].sha, sent.sha);

  engineB.sendText("hello back from the desktop");
  await tick(60);
  const back = stepOf(eventsA, "message").filter((e) => e.direction === "in");
  assert.equal(back.length, 1, "offerer should receive the reply");
  assert.equal(back[0].text, "hello back from the desktop");
  assert.equal(back[0].verified, true);

  engineA.close("test finished");
  assert.equal(engineA.state, "closed");
  await tick(80);
  assert.equal(engineB.state, "closed", "peer must observe the close");
  assert.ok(stepOf(eventsB, "closed").find((e) => e.byPeer === true), "answerer must record a peer-initiated close");
});

test("engine refuses to send before the channel is open", async () => {
  const pair = makeLinkedPair();
  await pair.engineA.startOffer("direct");
  assert.throws(() => pair.engineA.sendText("too early"), /Not connected yet/);
});

test("empty text and oversized text are rejected locally", async () => {
  const pair = makeLinkedPair();
  await openSession(pair);
  assert.equal(pair.engineA.state, "open");

  assert.throws(() => pair.engineA.sendText(""), /empty/i);
  assert.throws(() => pair.engineA.sendText("x".repeat(api.HB_MAX_TEXT + 1)), /larger/i);
});

test("a tampered frame is detected, flagged, and never logged verbatim", async () => {
  const pair = makeLinkedPair();
  const { mock, engineB, eventsB } = pair;
  await openSession(pair);

  const answererChannel = mock.registry.channels.find((c) => c.peerIndex === 1 && c.readyState === "open");
  assert.ok(answererChannel, "answerer channel should be open");

  const secretText = "TAMPERED-PAYLOAD-DO-NOT-LOG";
  answererChannel.onmessage({
    data: JSON.stringify({
      t: "msg",
      v: 1,
      id: "m-injected",
      ts: Date.now(),
      sha: "deadbeefdeadbeefdeadbeefdeadbeef",
      text: secretText,
    }),
  });
  await tick(40);

  const integrity = stepOf(eventsB, "integrity");
  assert.equal(integrity.length, 1, "one integrity event expected");
  assert.equal(integrity[0].ok, false);
  assert.match(integrity[0].id, /m-injected/);

  const msg = stepOf(eventsB, "message").find((e) => e.id === "m-injected");
  assert.ok(msg, "the frame is still delivered for display");
  assert.equal(msg.verified, false, "the receiver must mark it unverified");

  const logs = stepOf(eventsB, "log");
  assert.ok(logs.some((l) => /Integrity check FAILED/.test(l.message)), "the failure must be reported");
  for (const entry of logs) {
    assert.ok(!String(entry.message).includes(secretText), "message text leaked into a log entry: " + entry.message);
  }
});

test("STUN mode puts exactly one public server in the config and never TURN", async () => {
  const mock = createMockRtc();
  const engine = api.createHumanBridge({
    factory: mock.factory,
    onEvent: () => {},
    mode: "stun",
    stunUrl: "stun:stun.example.test:3478",
    gatherTimeoutMs: 400,
  });
  await engine.startOffer("stun");
  const config = mock.registry.lastConfig;
  assert.equal(config.iceServers.length, 1, "exactly one STUN server");
  assert.equal(config.iceServers[0].urls, "stun:stun.example.test:3478");
  assert.ok(!/turn:/.test(JSON.stringify(config)), "TURN must never appear in the config");
});

test("direct mode sends an empty iceServers list", async () => {
  const mock = createMockRtc();
  const engine = api.createHumanBridge({
    factory: mock.factory,
    onEvent: () => {},
    mode: "direct",
    gatherTimeoutMs: 400,
  });
  await engine.startOffer("direct");
  assert.deepEqual(mock.registry.lastConfig.iceServers, []);
});

test("gathering timeout still exports a usable code and warns", async () => {
  const mock = createMockRtc({ gather: "timeout" });
  const events = [];
  const engine = api.createHumanBridge({
    factory: mock.factory,
    onEvent: (event) => events.push(event),
    gatherTimeoutMs: 140,
    connectTimeoutMs: 900,
  });
  const started = Date.now();
  const result = await engine.startOffer("direct");
  const elapsed = Date.now() - started;
  assert.ok(result.code.startsWith("HB1.O.D."), "partial gathering must still export a code");
  assert.ok(elapsed >= 100, "should have waited for the gather timeout, waited " + elapsed + "ms");
  assert.ok(elapsed < 2000, "should not hang");
  const warnings = stepOf(events, "log").filter((e) => e.level === "warn");
  assert.ok(warnings.some((w) => /did not complete/.test(w.message)), "timeout must be reported");
});

test("connection timeout produces FAILED and does not spawn extra peers", async () => {
  const mock = createMockRtc({ failOnConnect: true });
  const events = [];
  const engine = api.createHumanBridge({
    factory: mock.factory,
    onEvent: (event) => events.push(event),
    gatherTimeoutMs: 100,
    connectTimeoutMs: 250,
  });
  const offer = await engine.startOffer("direct");
  assert.ok(offer.code.length > 0);

  const fakeAnswer = api.hbEncodeCode("answer", "direct", {
    v: 1,
    id: "s",
    l: "PC",
    sdp: mock.baseSdp("answer", 1),
  });
  await engine.acceptAnswer(fakeAnswer);
  await tick(420);

  assert.equal(engine.state, "failed", "expected failed, got " + engine.state);
  const failures = stepOf(events, "failure");
  assert.equal(failures.length, 1, "exactly one failure event");
  assert.match(failures[0].reason, /Timed out|failed/i);
  assert.equal(mock.registry.peers.length, 1, "a timeout must not create a second peer");
});

test("mismatched signalling roles are refused with a clear message", async () => {
  const pair = makeLinkedPair();
  const offer = await pair.engineA.startOffer("direct");
  const answer = await pair.engineB.acceptOffer(offer.code);

  // A fresh, idle device that is handed an answer instead of an offer.
  const fresh = api.createHumanBridge({ factory: pair.mock.factory, onEvent: () => {}, gatherTimeoutMs: 100 });
  await assert.rejects(() => fresh.acceptOffer(answer.code), /answer code, not an offer/);

  // A device that never made an offer cannot apply an answer, even idle.
  const third = api.createHumanBridge({ factory: () => { throw new Error("unused"); }, onEvent: () => {} });
  await assert.rejects(() => third.acceptAnswer(offer.code), /did not create an offer/);

  // An engine mid-negotiation is guarded before any code is parsed.
  await assert.rejects(() => pair.engineA.acceptOffer(offer.code), /not idle|answer code/);
  assert.equal(pair.mock.registry.peers.length, 2, "refused codes must not open more peers");
});

test("a second offer on an active engine is refused and reuses no peer", async () => {
  const pair = makeLinkedPair();
  await pair.engineA.startOffer("direct");
  assert.equal(pair.mock.registry.peers.length, 1, "startOffer must create exactly one peer");
  await assert.rejects(() => pair.engineA.startOffer("direct"), /not idle/);
  assert.equal(pair.mock.registry.peers.length, 1, "a refused second offer must not spawn another peer");
});

test("activity log entries never contain message text", async () => {
  const pair = makeLinkedPair();
  const { engineA, engineB, eventsB } = pair;
  await openSession(pair);

  const secret = "TOP-SECRET-MESSAGE-STRING";
  engineA.sendText(secret);
  await tick(60);

  assert.equal(engineB.state, "open");
  const logs = stepOf(eventsB, "log");
  for (const entry of logs) {
    assert.ok(!String(entry.message).includes(secret), "message text leaked into a log event: " + entry.message);
  }
  const metadata = stepOf(eventsB, "message").filter((e) => e.direction === "in");
  assert.equal(metadata.length, 1);
  assert.ok(metadata[0].bytes > 0, "the log keeps size, not content");
});

test("snapshot exposes diagnostics without message history", async () => {
  const pair = makeLinkedPair();
  const { engineA } = pair;
  await openSession(pair);
  engineA.sendText("snapshot test");
  await tick(60);

  const snap = engineA.snapshot();
  assert.equal(snap.state, "open");
  assert.equal(snap.role, "offerer");
  assert.equal(snap.mode, "direct");
  assert.equal(snap.stunUrl, null);
  assert.ok(snap.localFingerprint && snap.localFingerprint.value);
  assert.ok(snap.remoteFingerprint && snap.remoteFingerprint.value);
  assert.ok(snap.sentCount >= 1);
  assert.equal(typeof snap.sessionId, "string");
  assert.ok(!JSON.stringify(snap).includes("snapshot test"), "snapshot must not carry message text");
});

test("the two peers present different DTLS fingerprints", async () => {
  const pair = makeLinkedPair();
  await openSession(pair);
  const a = pair.engineA.snapshot().localFingerprint;
  const b = pair.engineB.snapshot().localFingerprint;
  assert.ok(a && b, "both peers must expose a fingerprint");
  assert.notEqual(a.value, b.value, "each side must have its own DTLS key");
  assert.equal(pair.engineA.snapshot().remoteFingerprint.value, b.value, "the remote fingerprint must match the peer");
});

test("DTLS stats absence degrades gracefully instead of throwing", async () => {
  const pair = makeLinkedPair({ dtlsReported: false });
  await openSession(pair);
  const stats = await pair.engineA.refreshStats();
  assert.equal(stats.dtlsState, null);
  assert.equal(stats.dtlsCipher, null);
  assert.equal(stats.candidatePair, null);
});

test("reporting stats after a live session exposes DTLS and the candidate pair", async () => {
  const pair = makeLinkedPair();
  await openSession(pair);
  const stats = await pair.engineA.refreshStats();
  assert.equal(stats.dtlsState, "connected");
  assert.equal(stats.dtlsCipher, "TLS_AES_128_GCM_SHA256");
  assert.equal(stats.candidatePair.state, "succeeded");
});

test("a closed engine refuses to start again, which is why the host resets it", async () => {
  const pair = makeLinkedPair();
  await openSession(pair);
  pair.engineA.close("user pressed close");
  assert.equal(pair.engineA.state, "closed");
  await assert.rejects(() => pair.engineA.startOffer("direct"), /not idle/);

  // The documented recovery path: a fresh engine on the same factory works.
  const revived = api.createHumanBridge({
    factory: pair.mock.factory,
    onEvent: () => {},
    label: "Revived",
    mode: "direct",
    gatherTimeoutMs: 400,
  });
  await revived.startOffer("direct");
  assert.equal(revived.state, "offering");
});

/* -------------------------------- runner ------------------------------ */

let passed = 0;
const failures = [];
for (const item of tests) {
  try {
    await item.fn();
    passed += 1;
    console.log("PASS  " + item.name);
  } catch (error) {
    failures.push({ name: item.name, error });
    console.log("FAIL  " + item.name + "\n      " + (error && error.message ? error.message : String(error)));
  }
}

console.log("");
console.log(passed + "/" + tests.length + " engine tests passed");
if (failures.length > 0) process.exit(1);
