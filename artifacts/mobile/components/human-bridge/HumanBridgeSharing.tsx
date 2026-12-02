import { Feather } from "@expo/vector-icons";
import { router } from "expo-router";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { FONT } from "@/components/human-bridge/bridgeStyles";
import { useColors } from "@/hooks/useColors";

/**
 * Human Bridge sharing section.
 *
 * Text and file transfer are implemented and run over the same end-to-end
 * encrypted DataChannel as text (see app/bridge-text.tsx). This section is the
 * entry point into that screen, so the overview page never has to host a second,
 * divergent copy of the transfer UI.
 */
export function HumanBridgeSharing() {
  const colors = useColors();

  const items: {
    icon: React.ComponentProps<typeof Feather>["name"];
    label: string;
    desc: string;
  }[] = [
    { icon: "file-text", label: "Send text to PC", desc: "Snippets, links and notes" },
    { icon: "upload", label: "Send files to PC", desc: "Photos, documents and more" },
    { icon: "download", label: "Receive files from PC", desc: "Save PC files to this phone" },
  ];

  return (
    <View>
      <View style={[styles.headRow]}>
        <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>Sharing</Text>
        <View style={[styles.livePill, { backgroundColor: colors.primary + "22" }]}>
          <Text style={[styles.liveText, { color: colors.primary }]}>Live</Text>
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open the secure sharing screen"
        onPress={() => router.push("/bridge-text" as never)}
        style={({ pressed }) => [
          styles.group,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        {items.map((item, i) => (
          <React.Fragment key={item.label}>
            <View style={styles.row}>
              <View style={[styles.icon, { backgroundColor: colors.primary + "1f" }]}>
                <Feather name={item.icon} size={16} color={colors.primary} />
              </View>
              <View style={styles.text}>
                <Text style={[styles.label, { color: colors.foreground }]}>{item.label}</Text>
                <Text style={[styles.desc, { color: colors.mutedForeground }]}>{item.desc}</Text>
              </View>
              <Feather name="chevron-right" size={15} color={colors.mutedForeground} />
            </View>
            {i < items.length - 1 && <View style={[styles.sep, { backgroundColor: colors.border }]} />}
          </React.Fragment>
        ))}
      </Pressable>

      <Text style={[styles.footnote, { color: colors.mutedForeground }]}>
        Transfers run directly between this phone and your PC over an encrypted channel, verified by
        a fingerprint you can compare. Nothing passes through a server, and files are checked against
        a SHA-256 hash before they are kept.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  headRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  sectionLabel: {
    fontSize: 11,
    letterSpacing: 1.2,
    fontWeight: "700",
    textTransform: "uppercase",
    fontFamily: FONT.semibold,
  },
  livePill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 99 },
  liveText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.7 },
  group: { borderWidth: 1, borderRadius: 14, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 12, gap: 11 },
  icon: { width: 32, height: 32, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  text: { flex: 1 },
  label: { fontSize: 13, fontWeight: "600" },
  desc: { fontSize: 11, marginTop: 2 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 55 },
  footnote: { fontSize: 10.5, lineHeight: 15, marginTop: 10 },
});
