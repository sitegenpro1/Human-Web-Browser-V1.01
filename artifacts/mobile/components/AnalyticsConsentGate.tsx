import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";

import { useAnalytics } from "@/context/AnalyticsContext";
import { useColors } from "@/hooks/useColors";

/**
 * One-time, optional consent prompt.
 *
 * Shown once, on first launch, and only after the stored decision has been read.
 * Dismissing it without choosing leaves analytics off — silence is not consent.
 * The same decision can be changed later in Settings › Privacy.
 */
export function AnalyticsConsentGate() {
  const colors = useColors();
  const router = useRouter();
  const { ready, decision, decide } = useAnalytics();

  const visible = ready && decision === null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => {}}>
      <View style={styles.overlay}>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.iconWrap, { backgroundColor: colors.primary + "18" }]}>
            <Feather name="bar-chart-2" size={24} color={colors.primary} />
          </View>

          <Text style={[styles.title, { color: colors.foreground }]}>Usage analytics</Text>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            Help improve Human Web Browser by sharing anonymous usage counts — which features are
            used and whether transfers succeed.
          </Text>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            Never sent: pages you visit, searches, messages, file names or paths, IP addresses, or
            anything you type.
          </Text>

          <Pressable
            accessibilityRole="button"
            onPress={() => decide("granted")}
            style={({ pressed }) => [
              styles.primaryBtn,
              { backgroundColor: colors.primary, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Text style={[styles.primaryText, { color: colors.primaryForeground }]}>Allow analytics</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={() => decide("denied")}
            style={({ pressed }) => [
              styles.secondaryBtn,
              { borderColor: colors.border, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text style={[styles.secondaryText, { color: colors.foreground }]}>Not now</Text>
          </Pressable>

          <Pressable onPress={() => router.push("/privacy" as never)} hitSlop={8}>
            <Text style={[styles.link, { color: colors.primary }]}>Read the privacy policy</Text>
          </Pressable>

          <Text style={[styles.footnote, { color: colors.mutedForeground }]}>
            You can change this any time in Settings › Privacy.
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.72)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    borderRadius: 20,
    borderWidth: 1,
    padding: 24,
    alignItems: "center",
    gap: 10,
  },
  iconWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: { fontSize: 18, fontFamily: "Inter_700Bold", textAlign: "center" },
  body: { fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 19 },
  primaryBtn: {
    alignSelf: "stretch",
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: "center",
    marginTop: 6,
  },
  primaryText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  secondaryBtn: {
    alignSelf: "stretch",
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 12,
    alignItems: "center",
  },
  secondaryText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  link: { fontSize: 12, fontFamily: "Inter_600SemiBold", marginTop: 2 },
  footnote: { fontSize: 11, fontFamily: "Inter_400Regular", textAlign: "center", marginTop: 2 },
});
