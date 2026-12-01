/**
 * Client-side QR pre-validation for the Human Bridge pairing payload.
 *
 * SECURITY: this is a UX convenience ONLY. It gives the user fast, specific
 * feedback ("expired QR", "not on the same Wi-Fi") before we attempt a
 * connection. It is NOT a security boundary and must never be treated as one —
 * the native module re-parses and re-validates the payload authoritatively
 * (see `QrParser.kt`) and gates the entire handshake behind that validation.
 * The UI never bypasses, weakens, or substitutes for native validation.
 *
 * Mirrors the documented QR shape exactly (camelCase, single private IPv4,
 * lowercase-hex `sid`/`cred`/`pc`/`tls`, Unix-seconds `exp`). No secret field is
 * ever logged or displayed.
 */

export type QrCheck =
  | { ok: true }
  | { ok: false; reason: string };

const PRIVATE_IPV4 =
  /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;

const LOWER_HEX = /^[0-9a-f]+$/;

function isLowerHex(value: unknown, byteLen: number): boolean {
  return (
    typeof value === "string" &&
    value.length === byteLen * 2 &&
    LOWER_HEX.test(value)
  );
}

/**
 * Lightweight structural/expiry check on a scanned QR string.
 * Returns `{ ok: false, reason }` with a user-friendly message on failure.
 */
export function checkHumanBridgeQr(raw: string, nowEpochSec = Math.floor(Date.now() / 1000)): QrCheck {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "This isn't a Human Bridge QR code. Scan the pairing code shown on your PC." };
  }

  if (obj == null || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, reason: "This isn't a Human Bridge QR code." };
  }

  if (obj.v !== 1) {
    return { ok: false, reason: "This QR uses a different protocol version. Update the PC companion app." };
  }

  const ip = typeof obj.ip === "string" ? obj.ip : "";
  // Accept the documented private ranges. Loopback is dev-harness only and is
  // rejected here to match production behaviour.
  if (!PRIVATE_IPV4.test(ip)) {
    return {
      ok: false,
      reason: "This QR points outside your local network. The PC and phone must be on the same private Wi-Fi.",
    };
  }

  const port = obj.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, reason: "This QR has an invalid address. Generate a fresh QR on the PC." };
  }

  if (!isLowerHex(obj.sid, 16) || !isLowerHex(obj.cred, 32) || !isLowerHex(obj.pc, 32) || !isLowerHex(obj.tls, 32)) {
    return { ok: false, reason: "This QR is malformed. Generate a fresh QR on the PC." };
  }

  if (typeof obj.host !== "string" || obj.host.trim() === "") {
    return { ok: false, reason: "This QR is missing the PC name. Generate a fresh QR on the PC." };
  }

  if (typeof obj.exp !== "number" || !Number.isFinite(obj.exp)) {
    return { ok: false, reason: "This QR has no expiry. Generate a fresh QR on the PC." };
  }

  if (obj.exp <= nowEpochSec) {
    return { ok: false, reason: "This QR code has expired. Generate a fresh QR code on your PC and scan it again." };
  }

  return { ok: true };
}
