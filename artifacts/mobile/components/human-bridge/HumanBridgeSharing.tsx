import { Feather } from "@expo/vector-icons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { FONT } from "@/components/human-bridge/bridgeStyles";
import { useColors } from "@/hooks/useColors";

/**
 * Human Bridge sharing section.
 *
 * Phase 1 implements pairing only — text and file transfer are NOT implemented
 * end-to-end yet, so every control here is intentionally disabled and labelled
 * "coming soon". Nothing here initiates an unsupported operation or fakes
 * progress/data. The layout is structured so a future phase can enable real
 * send/receive controls and a transfer list without redesigning the section.
 */
export function HumanBridgeSharing() {
  const colors = useColors();

  const items: { icon: React.ComponentProps<typeof Feather>["name"]; label: string; desc: string }[] = [
    { icon: "file-text", label: "Send text to PC", desc: "Share snippets and links" },
    { icon: "upload", label: "Send files to PC", desc: "Photos, documents and more" },
    { icon: "download", label: "Receive files from PC", desc: "Save PC files to this phone" },
  ];

  return (
    <View>
      <View style={[styles.headRow]}>
        <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>Sharing</Text>
        <View style={[styles.soonPill, { backgroundColor: colors.warn + "22" }]}>
          <Text style={[styles.soonText, { color: colors.warn }]}>Coming soon</Text>
        </View>
      </View>

      <View style={[styles.group, { backgroundColor: colors.card, borderColor: colors.border }]}>
        {items.map((item, i) => (
          <React.Fragment key={item.label}>
            <View style={styles.row}>
              <View style={[styles.icon, { backgroundColor: colors.muted }]}>
                <Feather name={item.icon} size={16} color={colors.mutedForeground} />
              </View>
              <View style={styles.text}>
                <Text style={[styles.label, { color: colors.mutedForeground }]}>{item.label}</Text>
                <Text style={[styles.desc, { color: colors.mutedForeground }]}>{item.desc}</Text>
              </View>
              <Feather name="lock" size={14} color={colors.mutedForeground} />
            </View>
            {i < items.length - 1 && <View style={[styles.sep, { backgroundColor: colors.border }]} />}
          </React.Fragment>
        ))}
      </View>

      <Text style={[styles.footnote, { color: colors.mutedForeground }]}>
        Text and file transfer arrive in a future update. Pairing today securely links this phone to your PC so those
        features work the moment they ship.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  headRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8, marginLeft: 4 },
  sectionLabel: { fontSize: 10, fontFamily: FONT.bold, textTransform: "uppercase", letterSpacing: 1.2 },
  soonPill: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 10 },
  soonText: { fontSize: 11, fontFamily: FONT.semibold },
  group: { borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 14, gap: 12 },
  icon: { width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, gap: 2 },
  label: { fontSize: 15, fontFamily: FONT.semibold },
  desc: { fontSize: 12, fontFamily: FONT.regular },
  sep: { height: 1, marginLeft: 66 },
  footnote: { fontSize: 12, fontFamily: FONT.regular, lineHeight: 18, marginTop: 10, marginLeft: 4 },
});
