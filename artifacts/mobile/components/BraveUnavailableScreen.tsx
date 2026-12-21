import { Feather } from "@expo/vector-icons";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { useColors } from "@/hooks/useColors";

/**
 * Full-page screen shown instead of loading search.brave.com.
 *
 * Brave's endpoint answers this client with an HTTP 429 CAPTCHA, so the page
 * would never render. Rather than leaving a blank WebView or a one-line toast,
 * the browser shows this: what happened, why, and three ways out. It follows
 * the same visual language as the blocked-domain screen (icon disc, title,
 * body, primary/secondary actions) so it reads as a page, not as a crash.
 *
 * The WebView is never pointed at the blocked URL while this is on screen, and
 * every action navigates somewhere real, so there is no dead end and no stuck
 * loading bar.
 *
 * Rendered as an absolute overlay over the browser chrome, so the page the user
 * came from is still mounted underneath and "Return to previous page" is
 * instant.
 */
export function BraveUnavailableScreen({
  host,
  query,
  onBack,
  onGoogle,
  onDuckDuckGo,
}: {
  host: string;
  query: string | null;
  onBack: () => void;
  onGoogle: () => void;
  onDuckDuckGo: () => void;
}) {
  const colors = useColors();

  return (
    <View
      style={[styles.root, { backgroundColor: colors.background }]}
      accessibilityViewIsModal
    >
      {/* Header: back arrow + the blocked host, so the screen reads as a page */}
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Pressable onPress={onBack} hitSlop={10} style={styles.headerBack} accessibilityLabel="Return to previous page">
          <Feather name="arrow-left" size={19} color={colors.foreground} />
        </Pressable>
        <View style={[styles.hostChip, { backgroundColor: colors.addressBar }]}>
          <Feather name="slash" size={11} color={colors.mutedForeground} />
          <Text style={[styles.hostText, { color: colors.mutedForeground }]} numberOfLines={1}>
            {host}
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.icon, { backgroundColor: colors.warn + "18" }]}>
          <Feather name="search" size={34} color={colors.warn} />
        </View>

        <Text style={[styles.title, { color: colors.foreground }]}>
          Brave Search Temporarily Unavailable
        </Text>

        <Text style={[styles.body, { color: colors.mutedForeground }]}>
          Brave Search is temporarily unavailable in Human Web Browser due to a compatibility
          issue. Our team is working to restore support.
        </Text>

        {!!query && (
          <View style={[styles.queryBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.queryLabel, { color: colors.mutedForeground }]}>
              YOUR SEARCH
            </Text>
            <Text style={[styles.queryText, { color: colors.foreground }]} numberOfLines={2}>
              {query}
            </Text>
            <Text style={[styles.queryHint, { color: colors.mutedForeground }]}>
              Run it on Google or DuckDuckGo below.
            </Text>
          </View>
        )}

        <View style={[styles.note, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Feather name="info" size={13} color={colors.mutedForeground} />
          <Text style={[styles.noteText, { color: colors.mutedForeground }]}>
            Only Brave Search is affected. brave.com and every other website open normally.
          </Text>
        </View>

        <View style={styles.actions}>
          <Pressable
            onPress={onGoogle}
            style={({ pressed }) => [
              styles.primary,
              { backgroundColor: colors.primary, opacity: pressed ? 0.8 : 1 },
            ]}
            accessibilityRole="button"
          >
            <Feather name="search" size={15} color={colors.primaryForeground} />
            <Text style={[styles.primaryText, { color: colors.primaryForeground }]}>
              Search with Google
            </Text>
          </Pressable>

          <Pressable
            onPress={onDuckDuckGo}
            style={({ pressed }) => [
              styles.secondary,
              { backgroundColor: colors.card, borderColor: colors.border, opacity: pressed ? 0.8 : 1 },
            ]}
            accessibilityRole="button"
          >
            <Feather name="search" size={15} color={colors.foreground} />
            <Text style={[styles.secondaryText, { color: colors.foreground }]}>
              Search with DuckDuckGo
            </Text>
          </Pressable>

          <Pressable
            onPress={onBack}
            style={({ pressed }) => [styles.textBtn, { opacity: pressed ? 0.6 : 1 }]}
            accessibilityRole="button"
          >
            <Feather name="arrow-left" size={14} color={colors.mutedForeground} />
            <Text style={[styles.textBtnLabel, { color: colors.mutedForeground }]}>
              Return to previous page
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 40 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBack: { padding: 2 },
  hostChip: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    borderRadius: 9,
    paddingHorizontal: 10,
  },
  hostText: { flex: 1, fontSize: 12, fontFamily: "Inter_500Medium" },
  content: {
    flexGrow: 1,
    alignItems: "center",
    paddingHorizontal: 26,
    paddingTop: 44,
    paddingBottom: 44,
    gap: 12,
  },
  icon: {
    width: 76,
    height: 76,
    borderRadius: 38,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    letterSpacing: -0.4,
    textAlign: "center",
    lineHeight: 29,
  },
  body: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    lineHeight: 21,
    textAlign: "center",
  },
  queryBox: {
    width: "100%",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 3,
    marginTop: 4,
  },
  queryLabel: { fontSize: 9, fontFamily: "Inter_700Bold", letterSpacing: 1 },
  queryText: { fontSize: 14, fontFamily: "Inter_600SemiBold", lineHeight: 20 },
  queryHint: { fontSize: 11, fontFamily: "Inter_400Regular", lineHeight: 16 },
  note: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  noteText: { flex: 1, fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 17 },
  actions: { width: "100%", gap: 10, marginTop: 16 },
  primary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 50,
    borderRadius: 14,
  },
  primaryText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  secondary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 50,
    borderRadius: 14,
    borderWidth: 1,
  },
  secondaryText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  textBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
  },
  textBtnLabel: { fontSize: 13, fontFamily: "Inter_500Medium" },
});
