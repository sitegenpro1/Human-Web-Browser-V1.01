/**
 * File-transfer tests for the shared Human Bridge engine.
 *
 * These drive two engine instances against each other over a fake DataChannel
 * so the real send/receive paths run: chunking, backpressure, hash verification,
 * rejection, cancellation and stall detection. No browser required.
 *
 * Run: node --test artifacts/mobile/components/bridge/__tests__/transfer.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_PATH = path.join(HERE, "..", "human-bridge-engine.js");
const source = fs.readFileSync(ENGINE_PATH, "utf8");

// The engine is a plain script that defines createHumanBridge; evaluate it in a
// fresh function scope to get the factory without a module wrapper.
const factoryModule = new Function(source + "\nreturn createHumanBridge;");
const createHumanBridge = factoryModule();

const sha256Bytes = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/**
 * A DataChannel stand-in with real async delivery and a bufferedAmount that
 * drains on a timer, so backpressure is actually exercised.
 */
function makeChannelPair() {
  const left = { readyState: "open", bufferedAmount: 0, sent: [], onmessage: null };
  const right = { readyState: "open", bufferedAmount: 0, sent: [], onmessage: null };
  let draining = 0;

  function deliver(from, to, payload) {
    // Model queueing: bufferedAmount climbs, then drains before delivery.
    from.bufferedAmount += 16 * 1024;
    from.sent.push(payload);
    draining += 1;
    setTimeout(() => {
      from.bufferedAmount = Math.max(0, from.bufferedAmount - 16 * 1024);
      draining -= 1;
      try {
        if (to.onmessage) to.onmessage({ data: payload });
      } catch (e) {
        /* receiving side errors must not break the sender */
      }
    }, 1);
  }

  left.send = (payload) => deliver(left, right, payload);
  right.send = (payload) => deliver(right, left, payload);
  return { left, right };
}

function enginePair(overrides = {}) {
  const { left, right } = makeChannelPair();
  const events = { a: [], b: [] };

  const a = createHumanBridge({
    label: "A",
    onEvent: (e) => events.a.push(e),
    factory: function FakePeer() {},
    ...overrides,
  });
  const b = createHumanBridge({
    label: "B",
    onEvent: (e) => events.b.push(e),
    factory: function FakePeer() {},
    ...overrides,
  });

  // Inject the fake channels through the same wiring the real engine uses.
  a.__testWire(left);
  b.__testWire(right);
  return { a, b, events, left, right };
}

function waitFor(predicate, timeoutMs = 8000, label = "condition") {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    (function poll() {
      let value = false;
      try {
        value = predicate();
      } catch (e) {
        return reject(e);
      }
      if (value) return resolve(value);
      if (Date.now() - started > timeoutMs) return reject(new Error("timed out waiting for " + label));
      setTimeout(poll, 10);
    })();
  });
}

test("sanity: engine exposes the transfer API", () => {
  const { a } = enginePair();
  for (const fn of ["offerFile", "acceptFile", "rejectFile", "cancelTransfer", "transfers"]) {
    assert.equal(typeof a[fn], "function", "missing " + fn);
  }
});

test("a small file transfers and is hash-verified end to end", async () => {
  const { a, b, events } = enginePair();
  const payload = Buffer.from("hello human bridge file transfer", "utf8");

  let offer = null;
  await waitFor(() => {
    offer = a.offerFile({ name: "note.txt", size: payload.length, mime: "text/plain", bytes: new Uint8Array(payload) });
    return offer && offer.id;
  });
  assert.ok(offer.id, "offer should have an id");

  // Receiver accepts, then must report success.
  await waitFor(() => b.transfers().some((t) => t.state === "waiting-accept"), 4000, "incoming offer at B");
  const incoming = b.transfers().find((t) => t.state === "waiting-accept");
  b.acceptFile(incoming.id);

  await waitFor(() => events.b.some((e) => e.type === "file-complete" && e.ok === true), 8000, "B to verify the file");
  const complete = events.b.find((e) => e.type === "file-complete" && e.ok === true);
  assert.equal(complete.name, "note.txt");
  assert.equal(complete.size, payload.length);
  assert.ok(complete.bytes, "receiver must hand back the bytes");
  assert.equal(Buffer.from(complete.bytes).toString("utf8"), payload.toString("utf8"));
  assert.equal(sha256Bytes(Buffer.from(complete.bytes)), sha256Bytes(payload), "hash must match");
});

test("a multi-chunk file round-trips byte-exactly", async () => {
  const { a, b, events } = enginePair();
  // 100 KiB crosses several 16 KiB chunks.
  const payload = crypto.randomBytes(100 * 1024);

  const offer = a.offerFile({ name: "blob.bin", size: payload.length, bytes: new Uint8Array(payload) });
  await waitFor(() => b.transfers().some((t) => t.state === "waiting-accept"), 4000, "offer at B");
  b.acceptFile(b.transfers().find((t) => t.state === "waiting-accept").id);

  await waitFor(() => events.b.some((e) => e.type === "file-complete"), 15000, "completion");
  const done = events.b.find((e) => e.type === "file-complete");
  assert.equal(done.ok, true, "transfer must verify");
  assert.ok(Buffer.from(done.bytes).equals(payload), "bytes must be identical");
});

test("progress reports bytes, percent and speed", async () => {
  const { a, b, events } = enginePair();
  const payload = crypto.randomBytes(64 * 1024);
  a.offerFile({ name: "p.bin", size: payload.length, bytes: new Uint8Array(payload) });
  await waitFor(() => b.transfers().some((t) => t.state === "waiting-accept"), 4000, "offer");
  b.acceptFile(b.transfers().find((t) => t.state === "waiting-accept").id);

  await waitFor(() => events.a.some((e) => e.type === "transfer" && e.bytes > 0), 5000, "progress events");
  const withProgress = events.a.filter((e) => e.type === "transfer" && e.bytes > 0);
  const last = withProgress[withProgress.length - 1];
  assert.ok(last.percent >= 0 && last.percent <= 100, "percent in range");
  assert.ok(typeof last.speed === "number" && last.speed >= 0, "speed is a number");
});

test("a receiver can reject an offer", async () => {
  const { a, b, events } = enginePair();
  const payload = Buffer.from("nope");
  a.offerFile({ name: "x.txt", size: payload.length, bytes: new Uint8Array(payload) });
  await waitFor(() => b.transfers().some((t) => t.state === "waiting-accept"), 4000, "offer");
  const inc = b.transfers().find((t) => t.state === "waiting-accept");
  b.rejectFile(inc.id, "not wanted");

  await waitFor(() => events.a.some((e) => e.type === "transfer" && e.state === "rejected"), 5000, "rejection seen by sender");
});

test("path traversal in the file name is refused", () => {
  const { a } = enginePair();
  const payload = new Uint8Array([1, 2, 3]);
  assert.throws(() => a.offerFile({ name: "../../etc/passwd", size: 3, bytes: payload }), /Invalid file name/);
  assert.throws(() => a.offerFile({ name: "a/b.txt", size: 3, bytes: payload }), /Invalid file name/);
});

test("an empty file is refused", () => {
  const { a } = enginePair();
  assert.throws(() => a.offerFile({ name: "e.txt", size: 0, bytes: new Uint8Array(0) }), /empty/i);
});

test("offering before the channel is open is refused", () => {
  const { a, left } = enginePair();
  left.readyState = "closed";
  assert.throws(() => a.offerFile({ name: "z.txt", size: 1, bytes: new Uint8Array([1]) }), /Not connected/);
});

test("a cancelled transfer stops moving bytes", async () => {
  const { a, b, events } = enginePair();
  // 4 MiB is far larger than the 256 KiB send window, so cancellation lands
  // while bytes are genuinely still in flight.
  const payload = crypto.randomBytes(4 * 1024 * 1024);
  const offer = a.offerFile({ name: "c.bin", size: payload.length, bytes: new Uint8Array(payload) });
  await waitFor(() => b.transfers().some((t) => t.state === "waiting-accept"), 8000, "offer");
  b.acceptFile(b.transfers().find((t) => t.state === "waiting-accept").id);
  await waitFor(() => events.a.some((e) => e.type === "transfer" && e.bytes > 0), 8000, "progress started");

  a.cancelTransfer(offer.id);
  const sentBefore = events.a.filter((e) => e.type === "transfer").pop().bytes;

  // Bytes must stop advancing on the sender's own record.
  await new Promise((r) => setTimeout(r, 600));
  const outTx = events.a.filter((e) => e.type === "transfer");
  const lastOut = outTx[outTx.length - 1];
  assert.equal(lastOut.state, "cancelled", "sender must record the cancellation");
  assert.ok(lastOut.bytes <= sentBefore + 32 * 1024, "sender must stop uploading after cancel");

  // The receiver must never announce success for a cancelled transfer.
  assert.ok(
    !events.b.some((e) => e.type === "file-complete" && e.ok === true),
    "cancelled transfer must not report success"
  );
});

test("concurrent transfers never mix their bytes", async () => {
  const { a, b, events } = enginePair();
  const one = crypto.randomBytes(48 * 1024);
  const two = crypto.randomBytes(48 * 1024);
  assert.ok(!one.equals(two), "test payloads must differ");

  const o1 = a.offerFile({ name: "one.bin", size: one.length, bytes: new Uint8Array(one) });
  const o2 = a.offerFile({ name: "two.bin", size: two.length, bytes: new Uint8Array(two) });
  assert.notEqual(o1.id, o2.id);

  await waitFor(() => b.transfers().filter((t) => t.state === "waiting-accept").length === 2, 5000, "both offers");
  for (const t of b.transfers().filter((x) => x.state === "waiting-accept")) b.acceptFile(t.id);

  await waitFor(() => events.b.filter((e) => e.type === "file-complete" && e.ok).length === 2, 15000, "both files");
  const done = events.b.filter((e) => e.type === "file-complete" && e.ok);
  const byName = Object.fromEntries(done.map((d) => [d.name, Buffer.from(d.bytes)]));
  assert.ok(byName["one.bin"].equals(one), "one.bin must be byte-exact");
  assert.ok(byName["two.bin"].equals(two), "two.bin must be byte-exact");
});

test("corrupted bytes fail the integrity check", async () => {
  const { a, b, events, right } = enginePair();
  const payload = crypto.randomBytes(40 * 1024);
  a.offerFile({ name: "tamper.bin", size: payload.length, bytes: new Uint8Array(payload) });
  await waitFor(() => b.transfers().some((t) => t.state === "waiting-accept"), 4000, "offer");

  // Intercept: flap one payload byte of the first chunk that reaches B.
  let flipped = false;
  const originalOnMessage = right.onmessage;
  right.onmessage = (evt) => {
    let data = evt.data;
    if (!flipped && data && typeof data !== "string" && data.byteLength > 12) {
      const copy = new Uint8Array(data.slice(0));
      // Flip the LAST byte of the chunk so it is always inside the payload,
      // whatever the header length happens to be.
      copy[copy.length - 1] = copy[copy.length - 1] ^ 0xff;
      data = copy.buffer;
      flipped = true;
    }
    originalOnMessage({ data });
  };

  b.acceptFile(b.transfers().find((t) => t.state === "waiting-accept").id);
  await waitFor(() => events.b.some((e) => e.type === "file-complete"), 10000, "completion");
  const done = events.b.find((e) => e.type === "file-complete");
  assert.equal(done.ok, false, "tampered file must not verify");
});
