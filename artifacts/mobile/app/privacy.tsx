import { Feather } from "@expo/vector-icons";
import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";

const SECTIONS = [
  {
    title: "Overview",
    body:
      "Human Web Browser is a local-first application. Your browsing data, bookmarks, history, passwords, and research notes are stored exclusively on your device. We do not sell personal information. Anonymous usage counts are the only data that leaves the device; the Usage Analytics section lists exactly what they contain.",
  },
  {
    title: "Data We Do NOT Collect",
    body:
      "• Browsing history or URLs visited\n• Search queries\n• AI prompts or responses\n• Message contents or file contents\n• File names or file paths\n• Passwords or credentials stored in the vault\n• Bookmarks or research notes\n• Your IP address\n• The Advertising ID or other device identifiers\n• Crash reports, stack traces or error messages",
  },
  {
    title: "What Stays on Your Device",
    body:
      "All app data is stored locally in your device's own storage. Uninstalling the app permanently deletes all stored data.",
  },
  {
    title: "Domain Reputation Scoring",
    body:
      "Domain scores are calculated entirely on-device using built-in heuristics. No URLs are sent to external servers. The app does not use third-party reputation APIs that would expose your browsing habits.",
  },
  {
    title: "Location",
    body:
      "Location is only used if you tap Weather on the home screen. Nothing asks for it when the browser opens. If you allow it, your approximate coordinates (two decimal places) are sent to Open-Meteo (open-meteo.com) to fetch the forecast; they are not stored by us and are not linked to your identity. Websites only get your location if they ask and you choose Allow in the prompt — a refusal never blocks browsing. Denying location simply hides the weather.",
  },
  {
    title: "Network Requests",
    body:
      "The browser loads web pages you explicitly navigate to, just like any standard browser. These requests are made directly from your device to the destination server — no proxy, no logging, no middleman.",
  },
  {
    title: "Third-Party Services",
    body:
      "There are no advertising networks, crash reporting services or social login providers in this app, and no Advertising ID is collected or transmitted.\n\nOne analytics provider is used: Google Analytics for Firebase, described in the next section. It is the only third party that receives usage data.\n\nTwo optional third-party requests exist and are listed here in full:\n• Open-Meteo — receives approximate coordinates to return a weather forecast.\n• A public STUN server (Google) — used only if you enable the optional STUN mode in the direct HWB Link text bridge, so the two devices can discover each other. It sees your public IP and port, never message contents.\n\nNone of these receive your browsing history, search queries or file contents. The app does not contact an IP-echo service and does not display your IP address.",
  },
  {
    title: "Usage Analytics",
    body:
      "Human Web Browser counts anonymous usage with Google Analytics for Firebase. There is no consent popup and no blocking screen.\n\nWhere the law permits it, analytics is on from the first launch. Where prior consent is required — the European Economic Area, the United Kingdom and Switzerland — analytics stays off until you allow it from the notice on the home screen. You can turn it off at any time in Settings › Privacy, and the app is fully usable either way.\n\nWhat Firebase receives:\n• Automatic session data: that the app was opened, session length, first launch, app version, device model, operating system version and language. Google derives an approximate country or region from the connection IP address on its own servers; we never read, store or send your IP address ourselves.\n• Feature usage counts: which screens were opened — tabs, bookmarks, history, vault, firewall, scanner, downloads, research, HWB Link, settings, privacy.\n• The search engine you selected: Google Web Mode or DuckDuckGo. The engine name only, never the query.\n• That AI content was hidden.\n• HWB Link: whether pairing succeeded or failed and a reason category, and whether a file transfer succeeded, failed or was cancelled — with direction, a size range and a file-type group.\n• Coarse failures: which area failed (browser, HWB Link, downloads, vault, settings, startup) and a category such as network or timeout. No messages and no stack traces.\n\nNever sent: the pages you visit, your searches, AI prompts or responses, message content, file names, file paths, file contents, IP addresses, credentials, or anything you type. Every parameter is a short fixed token; any value that does not match the fixed list is discarded on the device and again inside the app’s native layer.\n\nAdvertising: the Advertising ID is disabled and excluded from the app, and ad personalisation and ad user-data signals are off.\n\nRegion handling: the app reads the region subtag of your device locale to decide whether consent is required. This is a heuristic, not proof of where you legally are — a device set to another region, or used while travelling, gets that region’s default. It is not a legal compliance mechanism on its own; the setting is always visible and you can change it either way.\n\nDisabling analytics stops collection immediately and clears data already queued on your device. Operational and security diagnostics stay on the device and are never uploaded.",
  },
  {
    title: "Children's Privacy",
    body:
      "This app is not directed at children under 13. We do not knowingly collect personal information from children.",
  },
  {
    title: "Changes to This Policy",
    body:
      "If the privacy policy changes in a future version, the updated policy will be included in that release. The effective date will be noted below.",
  },
  {
    title: "Contact",
    body:
      "For privacy-related questions or data deletion requests, contact us via the app's About page or through the app store listing.",
  },
];

export default function PrivacyScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  // The native stack header already renders this route's title and back button
  // (see app/_layout.tsx). Drawing a second bar here produced two stacked
  // headers on the Privacy Policy screen.
  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.heroBadge, { backgroundColor: colors.primary + "18", borderColor: colors.primary + "40" }]}>
          <Feather name="shield" size={28} color={colors.primary} />
          <Text style={[styles.heroSub, { color: colors.mutedForeground }]}>
            100% local-first · No ads · No ad tracking
          </Text>
        </View>

        {SECTIONS.map((section) => (
          <View
            key={section.title}
            style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>{section.title}</Text>
            <Text style={[styles.sectionBody, { color: colors.mutedForeground }]}>{section.body}</Text>
          </View>
        ))}

        <Text style={[styles.effective, { color: colors.mutedForeground }]}>
          Effective date: December 2026 · Human Web Browser v1.0
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 20, gap: 12 },
  heroBadge: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 24,
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  heroSub: { fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center" },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
    gap: 8,
  },
  sectionTitle: { fontSize: 15, fontFamily: "Inter_700Bold" },
  sectionBody: { fontSize: 13, fontFamily: "Inter_400Regular", lineHeight: 20 },
  effective: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    marginTop: 8,
  },
});
