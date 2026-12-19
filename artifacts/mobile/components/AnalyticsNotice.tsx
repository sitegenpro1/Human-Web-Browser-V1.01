import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useAnalytics } from "@/context/AnalyticsContext";
import { useColors } from "@/hooks/useColors";

/**
 * Non-blocking analytics opt-in notice.
 *
 * Rendered inline in the new-tab page (and never as an overlay), so it is only
 * shown where prior consent is legally required — EEA/UK/CH, or when the device
 * region could not be determined. Nothing is covered, nothing is gated: the
 * search bar above it works normally, and the user can ignore the card entirely
 * and keep browsing.
 *
 * "Not now" dismisses it and leaves collection disabled. Silence is never
 * treated as consent.
 */
export function AnalyticsNotice() {
  const colors = useColors();
  const router = useRouter();
  const { showNotice, decide, dismiss } = useAnalytics();

  if (!showNotice) return null;

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.head}>
        <View style={[styles.iconWrap, { backgroundColor: colors.primary + "18" }]}>
          <Feather name="bar-chart-2" size={14} color={colors.primary} />
        </View>
        <Text style={[styles.title, { color: colors.foreground }]}>Anonymous usage counts</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss analytics notice"
          hitSlop={10}
          onPress={dismiss}
          style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1 }]}
        >
          <Feather name="x" size={16} color={colors.mutedForeground} />
        </Pressable>
      </View>

      <Text style={[styles.body, { color: colors.mutedForeground }]}>
        Your region requires your permission before we collect anonymous usage counts — which
        features are used, whether transfers succeed. Never your pages, searches, messages, file
        names or IP address.
      </Text>

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          onPress={() => decide("granted")}
          style={({ pressed }) => [
            styles.allowBtn,
            { backgroundColor: colors.primary, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Text style={[styles.allowText, { color: colors.primaryForeground }]}>Allow</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => decide("denied")}
          style={({ pressed }) => [
            styles.denyBtn,
            { borderColor: colors.border, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Text style={[styles.denyText, { color: colors.foreground }]}>Not now</Text>
        </Pressable>
      </View>

      <Pressable onPress={() => router.push("/privacy" as never)} hitSlop={8}>
        <Text style={[styles.link, { color: colors.primary }]}>Read the privacy policy</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    gap: 8,
    marginTop: 12,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  iconWrap: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { flex: 1, fontSize: 14, fontFamily: "Inter_600SemiBold" },
  body: { fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 17 },
  actions: { flexDirection: "row", gap: 8, marginTop: 2 },
  allowBtn: { flex: 1, borderRadius: 10, paddingVertical: 9, alignItems: "center" },
  allowText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  denyBtn: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 9,
    alignItems: "center",
  },
  denyText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  link: { fontSize: 11, fontFamily: "Inter_600SemiBold", textAlign: "center", marginTop: 2 },
});
