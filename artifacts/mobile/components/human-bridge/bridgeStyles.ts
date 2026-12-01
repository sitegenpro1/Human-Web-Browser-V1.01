import type { TextStyle } from "react-native";

/**
 * Shared visual tokens for the Human Bridge feature.
 *
 * These mirror the existing HWB design language (see `constants/colors.ts`,
 * `app/(tabs)/more.tsx`, `app/firewall.tsx`): Inter type ramp, 16-radius cards
 * with a hairline border, and icon chips tinted with `primary + "1a"`.
 * Centralised here so every Human Bridge surface stays visually consistent.
 */

export const FONT = {
  regular: "Inter_400Regular" as const,
  medium: "Inter_500Medium" as const,
  semibold: "Inter_600SemiBold" as const,
  bold: "Inter_700Bold" as const,
};

export const sectionLabel: TextStyle = {
  fontSize: 10,
  fontFamily: FONT.bold,
  textTransform: "uppercase",
  letterSpacing: 1.2,
  marginLeft: 4,
  marginBottom: 6,
  marginTop: 2,
};

export const mono: TextStyle = {
  fontVariant: ["tabular-nums"],
};

/** Truncates a hex fingerprint to `ABCD1234…EFGH` style for display. */
export function shortFingerprint(fp: string, head = 8, tail = 6): string {
  if (fp.length <= head + tail + 1) return fp;
  return `${fp.slice(0, head)}…${fp.slice(-tail)}`;
}
