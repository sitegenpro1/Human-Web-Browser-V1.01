/**
 * Formatting helpers for the sharing panel.
 *
 * Kept in one place so the PC panel and the phone panel can never disagree
 * about how a size or a speed is displayed.
 */

/** 1234567 -> "1.2 MB" */
export function humanBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "\u2014";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** bytes/second -> "4.6 MB/s" */
export function humanRate(bytesPerSecond: number | null | undefined): string {
  if (!bytesPerSecond || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "\u2014";
  return `${humanBytes(bytesPerSecond)}/s`;
}

/** milliseconds remaining -> "12s" / "1m 05s" */
export function humanEta(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "\u2014";
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

/**
 * Reduces a file name to something safe to write to disk.
 *
 * The engine already rejects separators and "..", this is defence in depth:
 * a received name becomes a path on the phone, so it must never carry a
 * directory component, a null byte, or a leading dot that hides the file.
 */
export function safeFileName(name: string): string {
  const base = String(name || "file").replace(/[\\/\u0000]/g, "_").trim();
  if (!base || base === "." || base === "..") return "file";
  return base.slice(0, 120);
}
