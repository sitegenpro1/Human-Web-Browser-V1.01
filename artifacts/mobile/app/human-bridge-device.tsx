import { Feather } from "@expo/vector-icons";
import { useRouter, useLocalSearchParams } from "expo-router";
import React, { useMemo, useState } from "react";
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { FONT, mono } from "@/components/human-bridge/bridgeStyles";
import { getHumanBridgeClient } from "@/modules/human-bridge-client";
import { useColors } from "@/hooks/useColors";

/**
 * Trusted-PC detail: hostname, full fingerprint (view/copy), last-paired time,
 * and a deliberate, confirm-gated revoke.
 *
 * Security: the fingerprint is the PC's long-term public identity (SHA-256 of its
 * SPKI) — it is safe to display and copy. No credential, session id, private key
 * or signature is ever stored or shown. Revoking only deletes the local trust
 * record; the PC is not contacted.
 */
export default function HumanBridgeDeviceScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const native = getHumanBridgeClient();
  const { fingerprint: fpParam } = useLocalSearchParams<{ fingerprint?: string | string[] }>();
  const fingerprint = typeof fpParam === "string" ? fpParam : Array.isArray(fpParam) ? (fpParam[0] ?? "") : "";
  const [copied, setCopied] = useState(false);

  const device = useMemo(
    () => native?.getTrustedDevices().find((d) => d.fingerprint === fingerprint) ?? null,
    [native, fingerprint],
  );

  const topPad = Platform.OS === "web" ? 67 : insets.top;

  const copyFingerprint = async () => {
    if (!device) return;
    await Clipboard.setStringAsync(device.fingerprint);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const revoke = () => {
    if (!device || !native) return;
    Alert.alert(
      "Revoke trust",
      `Remove "${device.host}" from trusted devices? You'll need to pair again to connect to this PC.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Revoke",
          style: "destructive",
          onPress: () => {
            native.removeTrustedDevice(device.fingerprint);
            router.back();
          },
        },
      ],
    );
  };

  if (!device) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background, paddingTop: topPad + 8 }]}>
        <Header colors={colors} onBack={() => router.back()} title="Trusted PC" />
        <View style={styles.missing}>
          <Feather name="alert-circle" size={24} color={colors.mutedForeground} />
          <Text style={[styles.missingText, { color: colors.mutedForeground }]}>This trusted PC is no longer available.</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { paddingTop: topPad + 8, backgroundColor: colors.toolbar, borderBottomColor: colors.border }]}>
        <Pressable hitSlop={12} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })} onPress={() => router.back()}>
          <Feather name="arrow-left" size={22} color={colors.foreground} />
        </Pressable>
        <View style={styles.headerTitle}>
          <Text style={[styles.title, { color: colors.foreground }]}>{device.host}</Text>
          <Text style={[styles.subtitle, { color: colors.clean }]}>Trusted · Paired</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Fingerprint card */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.cardHead}>
            <View style={[styles.iconChip, { backgroundColor: colors.primary + "1a" }]}>
              <Feather name="shield" size={18} color={colors.primary} />
            </View>
            <View style={styles.cardHeadText}>
              <Text style={[styles.cardTitle, { color: colors.foreground }]}>Device fingerprint</Text>
              <Text style={[styles.cardDesc, { color: colors.mutedForeground }]}>
                Unique, verified identity of this PC.
              </Text>
            </View>
          </View>
          <View style={[styles.fpBox, { backgroundColor: colors.muted }]}>
            <Text style={[styles.fpText, { color: colors.foreground }]} selectable>
              {device.fingerprint}
            </Text>
          </View>
          <Pressable style={[styles.copyBtn, { backgroundColor: copied ? colors.clean : colors.primary }]} onPress={copyFingerprint}>
            <Feather name={copied ? "check" : "copy"} size={16} color={colors.primaryForeground} />
            <Text style={[styles.copyBtnText, { color: colors.primaryForeground }]}>
              {copied ? "Copied" : "Copy fingerprint"}
            </Text>
          </Pressable>
        </View>

        {/* Details */}
        <View style={[styles.infoCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <InfoRow label="PC name" value={device.host} colors={colors} last />
          <InfoRow label="Last paired" value={formatDateTime(device.lastSeen)} colors={colors} last />
        </View>

        {/* Explanation */}
        <View style={[styles.explain, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Feather name="info" size={15} color={colors.mutedForeground} />
          <Text style={[styles.explainText, { color: colors.mutedForeground }]}>
            This record only lets this phone recognize the PC during a future pairing. Revoking it doesn't notify the
            PC and doesn't change anything on it.
          </Text>
        </View>

        <Pressable style={[styles.revokeBtn, { borderColor: colors.destructive }]} onPress={revoke}>
          <Feather name="trash-2" size={16} color={colors.destructive} />
          <Text style={[styles.revokeText, { color: colors.destructive }]}>Revoke trust</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

function Header({ colors, onBack, title }: { colors: ReturnType<typeof useColors>; onBack: () => void; title: string }) {
  return (
    <View style={[styles.header, { backgroundColor: colors.toolbar, borderBottomColor: colors.border }]}>
      <Pressable hitSlop={12} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })} onPress={onBack}>
        <Feather name="arrow-left" size={22} color={colors.foreground} />
      </Pressable>
      <View style={styles.headerTitle}>
        <Text style={[styles.title, { color: colors.foreground }]}>{title}</Text>
      </View>
    </View>
  );
}

function InfoRow({ label, value, colors, last }: { label: string; value: string; colors: ReturnType<typeof useColors>; last?: boolean }) {
  return (
    <View style={[styles.infoRow, !last && { borderBottomWidth: 1, borderBottomColor: colors.border }]}>
      <Text style={[styles.infoLabel, { color: colors.mutedForeground }]}>{label}</Text>
      <Text style={[styles.infoValue, { color: colors.foreground }]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

function formatDateTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "Recently";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "Recently";
  return d.toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 18, paddingBottom: 14 },
  headerTitle: { flex: 1, gap: 2 },
  title: { fontSize: 19, fontFamily: FONT.bold },
  subtitle: { fontSize: 12, fontFamily: FONT.semibold },
  content: { padding: 20, gap: 16, paddingBottom: 40 },
  card: { borderRadius: 16, borderWidth: 1, padding: 18, gap: 14 },
  cardHead: { flexDirection: "row", gap: 12, alignItems: "center" },
  iconChip: { width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  cardHeadText: { flex: 1, gap: 2 },
  cardTitle: { fontSize: 15, fontFamily: FONT.semibold },
  cardDesc: { fontSize: 12, fontFamily: FONT.regular },
  fpBox: { borderRadius: 10, padding: 12 },
  fpText: { fontSize: 12, fontFamily: FONT.medium, ...mono, lineHeight: 18 },
  copyBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 12, borderRadius: 12 },
  copyBtnText: { fontSize: 14, fontFamily: FONT.semibold },
  infoCard: { borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  infoRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 14, gap: 12 },
  infoLabel: { fontSize: 13, fontFamily: FONT.regular },
  infoValue: { fontSize: 14, fontFamily: FONT.semibold, flexShrink: 1 },
  explain: { flexDirection: "row", gap: 10, borderRadius: 14, borderWidth: 1, padding: 14, alignItems: "flex-start" },
  explainText: { flex: 1, fontSize: 12, fontFamily: FONT.regular, lineHeight: 18 },
  revokeBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, borderRadius: 12, borderWidth: 1 },
  revokeText: { fontSize: 15, fontFamily: FONT.semibold },
  missing: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 },
  missingText: { fontSize: 14, fontFamily: FONT.regular, textAlign: "center" },
});
