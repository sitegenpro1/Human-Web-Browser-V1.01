import { Feather } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import React, { useCallback } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";

import { FONT } from "@/components/human-bridge/bridgeStyles";

/** Metadata the native module returns once a received file is published. */
export type SavedFileInfo = {
  contentUri: string;
  displayName: string;
  mimeType: string;
  size: number;
  relativePath: string;
  fullLocation: string;
};

/** Feather icon for a MIME type. Falls back to a generic document. */
export function iconForMime(mime: string): keyof typeof Feather.glyphMap {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "music";
  if (mime === "application/pdf") return "file-text";
  if (mime === "application/zip" || mime.includes("compressed") || mime.includes("archive")) {
    return "archive";
  }
  if (mime.startsWith("text/")) return "type";
  return "file";
}

/** Short type label, e.g. "PDF", "ZIP", "MP4". */
function extensionOf(name: string): string {
  const at = name.lastIndexOf(".");
  if (at <= 0 || at === name.length - 1) return "";
  return name.slice(at + 1);
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

type Props = {
  file: SavedFileInfo;
  colors: {
    card: string;
    border: string;
    foreground: string;
    mutedForeground: string;
    primary: string;
    primaryForeground: string;
    muted: string;
    clean: string;
  };
  onOpen: (file: SavedFileInfo) => void;
  onShare: (file: SavedFileInfo) => void;
};

/**
 * Completed received-file card: identity, size, type, the exact saved location and the
 * three actions that actually work (Open, Share, Copy location). No fake "show in folder".
 */
export function ReceivedFileCard({ file, colors, onOpen, onShare }: Props) {
  const copyLocation = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(file.fullLocation);
      Alert.alert("Location copied", file.fullLocation);
    } catch {
      Alert.alert("Couldn't copy location", file.fullLocation);
    }
  }, [file.fullLocation]);

  const ext = extensionOf(file.displayName);
  const label = ext ? ext.toUpperCase().slice(0, 5) : "FILE";

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.header}>
        <View style={[styles.iconWrap, { backgroundColor: colors.muted }]}>
          <Feather name={iconForMime(file.mimeType)} size={20} color={colors.primary} />
        </View>
        <View style={styles.headBody}>
          <Text style={[styles.name, { color: colors.foreground }]} numberOfLines={2}>
            {file.displayName}
          </Text>
          <View style={styles.metaRow}>
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>
              {formatBytes(file.size)}
            </Text>
            <View style={[styles.dot, { backgroundColor: colors.mutedForeground }]} />
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>{label}</Text>
          </View>
        </View>
        <Feather name="check-circle" size={18} color={colors.clean} />
      </View>

      <View style={[styles.savedRow, { borderColor: colors.border }]}>
        <Feather name="folder" size={13} color={colors.mutedForeground} />
        <Text style={[styles.savedText, { color: colors.mutedForeground }]} numberOfLines={1}>
          {file.relativePath}
        </Text>
      </View>

      <View style={styles.actions}>
        <Pressable
          style={({ pressed }) => [
            styles.action,
            { backgroundColor: colors.primary, opacity: pressed ? 0.75 : 1 },
          ]}
          onPress={() => onOpen(file)}
          accessibilityRole="button"
          accessibilityLabel={`Open ${file.displayName}`}
        >
          <Feather name="external-link" size={14} color={colors.primaryForeground} />
          <Text style={[styles.actionText, { color: colors.primaryForeground }]}>Open</Text>
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.action,
            styles.secondary,
            { backgroundColor: colors.muted, opacity: pressed ? 0.75 : 1 },
          ]}
          onPress={() => onShare(file)}
          accessibilityRole="button"
          accessibilityLabel={`Share ${file.displayName}`}
        >
          <Feather name="share-2" size={14} color={colors.foreground} />
          <Text style={[styles.actionText, { color: colors.foreground }]}>Share</Text>
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.action,
            styles.secondary,
            { backgroundColor: colors.muted, opacity: pressed ? 0.75 : 1 },
          ]}
          onPress={copyLocation}
          accessibilityRole="button"
          accessibilityLabel="Copy file location"
        >
          <Feather name="copy" size={14} color={colors.foreground} />
          <Text style={[styles.actionText, { color: colors.foreground }]}>Copy location</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { maxWidth: "92%", borderRadius: 16, borderWidth: 1, padding: 12, gap: 10 },
  header: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  iconWrap: { width: 38, height: 38, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  headBody: { flex: 1, gap: 3 },
  name: { fontSize: 13.5, fontFamily: FONT.semibold, lineHeight: 18 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  meta: { fontSize: 11.5 },
  dot: { width: 2.5, height: 2.5, borderRadius: 1.5, opacity: 0.6 },
  savedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  savedText: { fontSize: 11.5, flex: 1 },
  actions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  secondary: { flexShrink: 1 },
  actionText: { fontSize: 12, fontFamily: FONT.semibold },
});
