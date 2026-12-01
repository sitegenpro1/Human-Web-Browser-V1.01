import { Feather } from "@expo/vector-icons";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { FONT, mono, shortFingerprint } from "@/components/human-bridge/bridgeStyles";
import type { TrustedDevice } from "@/modules/human-bridge-client";
import { useColors } from "@/hooks/useColors";

type Props = {
  devices: TrustedDevice[];
  onOpen: (fingerprint: string) => void;
};

function formatLastSeen(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "Recently";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "Recently";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return `Today, ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Trusted-PC list for the Human Bridge overview.
 *
 * Rows navigate to a detail view (full fingerprint, revoke). Only the hostname
 * and a truncated fingerprint are shown here — no credentials or key material.
 * `lastSeen` reflects the actual timestamp the native store records on a
 * successful pairing; it is never invented.
 */
export function HumanBridgeTrustedDevices({ devices, onOpen }: Props) {
  const colors = useColors();

  if (devices.length === 0) {
    return (
      <View style={[styles.empty, { borderColor: colors.border }]}>
        <View style={[styles.emptyIcon, { backgroundColor: colors.primary + "1a" }]}>
          <Feather name="monitor" size={22} color={colors.primary} />
        </View>
        <Text style={[styles.emptyTitle, { color: colors.foreground }]}>No trusted PCs yet</Text>
        <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
          Scan your PC's QR code to pair it. Paired PCs appear here so you can review or revoke trust.
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.group, { backgroundColor: colors.card, borderColor: colors.border }]}>
      {devices.map((device, i) => (
        <React.Fragment key={device.fingerprint}>
          <Pressable
            style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
            onPress={() => onOpen(device.fingerprint)}
            accessibilityLabel={`Trusted PC ${device.host}, open details`}
          >
            <View style={[styles.icon, { backgroundColor: colors.primary + "1a" }]}>
              <Feather name="monitor" size={16} color={colors.primary} />
            </View>
            <View style={styles.text}>
              <Text style={[styles.host, { color: colors.foreground }]} numberOfLines={1}>
                {device.host}
              </Text>
              <Text style={[styles.meta, { color: colors.mutedForeground }]} numberOfLines={1}>
                {shortFingerprint(device.fingerprint)} · Paired {formatLastSeen(device.lastSeen)}
              </Text>
            </View>
            <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
          </Pressable>
          {i < devices.length - 1 && <View style={[styles.sep, { backgroundColor: colors.border }]} />}
        </React.Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  empty: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderRadius: 16,
    padding: 22,
    alignItems: "center",
    gap: 8,
  },
  emptyIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", marginBottom: 2 },
  emptyTitle: { fontSize: 15, fontFamily: FONT.semibold },
  emptyText: { fontSize: 13, fontFamily: FONT.regular, textAlign: "center", lineHeight: 19, paddingHorizontal: 8 },
  group: { borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 14, gap: 12 },
  icon: { width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, gap: 3 },
  host: { fontSize: 15, fontFamily: FONT.semibold },
  meta: { fontSize: 12, fontFamily: FONT.regular, ...mono },
  sep: { height: 1, marginLeft: 66 },
});
