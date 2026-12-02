/**
 * File I/O for the sharing panel.
 *
 * All of this runs on the JS side because the bytes belong to the UI layer; the
 * transport (the WebView host and the pinned DTLS channel underneath it) never
 * touches the filesystem. Received files go to the app's private document
 * directory, which needs no storage permission on any Android version.
 */

import { Directory, File, Paths } from "expo-file-system";

import { safeFileName } from "./transferFormat";

/** Hard ceiling that matches the engine's own limit. */
export const MAX_FILE_BYTES = 512 * 1024 * 1024;

export type PickedFile = {
  name: string;
  mime: string;
  size: number;
  /** Base64 of the file content, ready to hand to the WebView. */
  base64: string;
};

export class FileTooLargeError extends Error {
  constructor(size: number) {
    super(
      `That file is ${(size / (1024 * 1024)).toFixed(1)} MB. The limit is 512 MB.`
    );
    this.name = "FileTooLargeError";
  }
}

export class NoFileChosenError extends Error {
  constructor() {
    super("No file was chosen.");
    this.name = "NoFileChosenError";
  }
}

function guessMime(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const map: Record<string, string> = {
    txt: "text/plain",
    md: "text/markdown",
    json: "application/json",
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    mp4: "video/mp4",
    mov: "video/quicktime",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    zip: "application/zip",
    apk: "application/vnd.android.package-archive",
  };
  return map[ext] ?? "application/octet-stream";
}

/**
 * Opens the Android document picker and reads the chosen file into base64.
 *
 * Throws NoFileChosenError when the user backs out, so the caller can stay
 * silent instead of showing an error for an intentional cancel.
 */
export async function pickFileForSending(): Promise<PickedFile> {
  const picked = await File.pickFileAsync();

  if (picked.canceled || !picked.result) throw new NoFileChosenError();

  const file = picked.result;
  const name = String(file.name || "file");
  const size = Number(file.size ?? 0);

  if (size > MAX_FILE_BYTES) throw new FileTooLargeError(size);
  if (size <= 0) throw new Error("That file is empty, so there is nothing to send.");

  const base64 = await file.base64();
  if (!base64) throw new Error("The file could not be read.");

  return {
    name,
    mime: String(file.type || "") || guessMime(name),
    size,
    base64,
  };
}

/** Decodes base64 into a byte array without relying on Buffer or atob. */
function base64ToBytes(base64: string): Uint8Array {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let byteIndex = 0;
  let buffer = 0;
  let bits = 0;

  for (let i = 0; i < clean.length; i += 1) {
    const value = alphabet.indexOf(clean[i]);
    if (value === -1) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[byteIndex] = (buffer >> bits) & 0xff;
      byteIndex += 1;
    }
  }
  return bytes.subarray(0, byteIndex);
}

/** Where received files land: app-private, no permission prompt. */
function receivedDirectory(): Directory {
  const dir = new Directory(Paths.document, "HumanBridge");
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

/**
 * Writes a verified received file to the app's document directory.
 *
 * Returns the path so the UI can show where it went. Never overwrites silently:
 * a name that already exists gets a numeric suffix, so receiving the same file
 * twice does not destroy the first copy.
 */
export async function saveReceivedFile(input: {
  name: string;
  base64: string;
}): Promise<{ uri: string; size: number }> {
  const dir = receivedDirectory();
  const base = safeFileName(input.name);

  let target = new File(dir, base);
  if (target.exists) {
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    let counter = 2;
    while (target.exists && counter < 1000) {
      target = new File(dir, `${stem} (${counter})${ext}`);
      counter += 1;
    }
  }

  const bytes = base64ToBytes(input.base64);
  target.create({ overwrite: true, intermediates: true });
  target.write(bytes);

  return { uri: target.uri, size: bytes.length };
}
