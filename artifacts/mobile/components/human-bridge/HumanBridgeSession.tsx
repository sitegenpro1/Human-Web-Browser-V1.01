import { Feather } from "@expo/vector-icons";
import { useEventListener } from "expo";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, PermissionsAndroid, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

import { FONT, mono } from "@/components/human-bridge/bridgeStyles";
import { ReceivedFileCard, formatBytes as formatBytesShared, type SavedFileInfo } from "@/components/human-bridge/ReceivedFileCard";
import {
  getHumanBridgeClient,
  type ConnectionEvent,
  type FileOfferEvent,
  type TextEvent,
  type TransferCompleteEvent,
  type TransferSnapshot,
} from "@/modules/human-bridge-client";
import { trackTransfer } from "@/lib/analytics";
import { useColors } from "@/hooks/useColors";

type ChatItem =
  | { kind: "text"; id: string; text: string; direction: "incoming" | "outgoing"; delivered?: boolean }
  | {
      kind: "file";
      id: string;
      name: string;
      size: number;
      direction: "incoming" | "outgoing";
      status: string;
      progress: number;
      error?: string | null;
      /** Bytes actually received, for the live counter. */
      transferred?: number;
      /** Bytes/second once enough samples exist. */
      speed?: number;
      /** Seconds remaining, only when the estimate is stable. */
      eta?: number | null;
      /** Present once a received file is published to Downloads. */
      saved?: SavedFileInfo | null;
      /** When all bytes arrived; drives the Verifying -> Saving label handoff. */
      verifiedAt?: number;
    };

function formatBytes(n: number): string {
  return formatBytesShared(n);
}

/** Remaining time, rounded coarsely so it doesn't flicker every render. */
function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s left`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins}m left`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m left`;
}

/** Transfer stage copy. Never says "completed" before the file is really published. */
function stageLabel(it: Extract<ChatItem, { kind: "file" }>): string {
  if (it.saved) return "Saved to Downloads / HWB Link";
  switch (it.status) {
    case "active":
      if (it.progress < 1) return "Receiving file…";
      // All bytes are in. Show "Verifying…" first, then "Saving…" once the digest has
      // had time to be compared — verification is fast, publishing can take seconds on
      // legacy (media scan), so this tracks the real stage instead of guessing.
      return it.verifiedAt && Date.now() - it.verifiedAt > 700
        ? "Saving to Downloads…"
        : "Verifying file integrity…";
    case "completed":
      return "File received successfully";
    case "cancelled":
      return "Transfer cancelled";
    case "failed":
      return "Couldn't save file";
    case "rejected":
      return "Declined";
    default:
      return "Waiting for acceptance…";
  }
}

/**
 * Live Human Bridge session (Phase 2): bidirectional text + file transfer over the pinned
 * TLS connection. UI only — the native module owns the connection, framing and transfer
 * engine. "Delivered" reflects a real socket write / receiver acknowledgement, never an
 * optimistic guess. Message contents are never logged.
 */
export function HumanBridgeSession({
  native,
  host,
  onDisconnected,
}: {
  native: NonNullable<ReturnType<typeof getHumanBridgeClient>>;
  host: string;
  onDisconnected: (reason: string) => void;
}) {
  const colors = useColors();
  const [items, setItems] = useState<ChatItem[]>([]);
  const [draft, setDraft] = useState("");
  const [offer, setOffer] = useState<FileOfferEvent | null>(null);
  const [sending, setSending] = useState(false);
  const listRef = useRef<any>(null);
  // transferId (from native) -> chat item id, so progress events update the right bubble.
  const transferItems = useRef<Map<number, string>>(new Map());
  // chat item id awaiting its native transfer id (outgoing send).
  const pendingOutgoing = useRef<string | null>(null);
  // Per-transfer rate samples for speed / ETA.
  const samples = useRef<Map<number, { at: number; bytes: number; speed?: number }>>(new Map());
  // Transfer ids whose "all bytes arrived" moment has already been recorded.
  const verifiedIds = useRef<Set<number>>(new Set());
  // Bumped once after the verifying stage so the label can advance to "Saving…".
  const [, setStageTick] = useState(0);

  const pushItem = useCallback((item: ChatItem) => {
    setItems((prev) => [...prev, item]);
  }, []);

  const updateFileItem = useCallback((itemId: string, patch: Partial<Extract<ChatItem, { kind: "file" }>>) => {
    setItems((prev) =>
      prev.map((it) => (it.kind === "file" && it.id === itemId ? ({ ...it, ...patch } as ChatItem) : it)),
    );
  }, []);

  useEventListener(native, "onConnection", (event: ConnectionEvent) => {
    if (event.status === "disconnected") onDisconnected(event.reason ?? "connection closed");
  });

  useEventListener(native, "onText", (event: TextEvent) => {
    pushItem({
      kind: "text",
      id: `t-${event.timestamp}-${Math.random().toString(36).slice(2, 7)}`,
      text: event.text,
      direction: event.direction,
      delivered: event.delivered,
    });
  });

  useEventListener(native, "onFileOffer", (event: FileOfferEvent) => setOffer(event));

  useEventListener(native, "onTransfer", (snap: TransferSnapshot) => {
    // Bind an outgoing send to its placeholder bubble on the first progress event.
    if (snap.direction === "outgoing" && pendingOutgoing.current && !transferItems.current.has(snap.id)) {
      transferItems.current.set(snap.id, pendingOutgoing.current);
      pendingOutgoing.current = null;
    }
    const itemId = transferItems.current.get(snap.id);
    if (!itemId) return;

    // Speed/ETA from consecutive samples. The first sample has no delta, so no ETA is
    // shown until a real rate exists — that avoids the wild estimates at t=0.
    const now = Date.now();
    const prev = samples.current.get(snap.id);
    let speed: number | undefined;
    let eta: number | null = null;
    if (prev && now > prev.at) {
      const dBytes = snap.transferred - prev.bytes;
      const dt = (now - prev.at) / 1000;
      if (dBytes > 0 && dt > 0) {
        const instant = dBytes / dt;
        // Exponential smoothing keeps the number readable instead of jittering.
        speed = prev.speed ? prev.speed * 0.7 + instant * 0.3 : instant;
        const remaining = snap.size - snap.transferred;
        // Only estimate after 1s of real data and 2% progress.
        if (snap.progress > 0.02 && speed > 1024) {
          const secs = remaining / speed;
          eta = secs > 0 && secs < 86400 ? secs : null;
        }
      }
    }
    samples.current.set(snap.id, { at: now, bytes: snap.transferred, speed: speed ?? prev?.speed });

    // Mark the moment all bytes arrived, then re-render once after the digest has had
    // time to be compared so the label moves from Verifying to Saving.
    const finishedBytes = snap.progress >= 1 && snap.status === "active";
    if (finishedBytes && !verifiedIds.current.has(snap.id)) {
      verifiedIds.current.add(snap.id);
      updateFileItem(itemId, { verifiedAt: now });
      setTimeout(() => setStageTick((t) => t + 1), 900);
    }

    updateFileItem(itemId, {
      status: snap.status,
      progress: snap.progress,
      error: snap.error,
      transferred: snap.transferred,
      speed,
      eta,
    });
  });

  useEventListener(native, "onTransferComplete", (event: TransferCompleteEvent) => {
    const itemId = transferItems.current.get(event.transfer.id);
    const saved: SavedFileInfo | null =
      event.ok && event.contentUri && event.displayName && event.mimeType && event.fullLocation
        ? {
            contentUri: event.contentUri,
            displayName: event.displayName,
            mimeType: event.mimeType,
            size: Number(event.size ?? event.transfer.size),
            relativePath: String(event.relativePath ?? "Downloads/HWB Link"),
            fullLocation: event.fullLocation,
          }
        : null;

    if (itemId) {
      // A cancelled/rejected transfer is not a save failure — keep its own status so the
      // bubble reads "Transfer cancelled" instead of "Couldn't save file".
      const status = event.transfer.status;
      const userStopped = status === "cancelled" || status === "rejected";

      // Analytics: direction, outcome, size bucket and MIME group only. No file
      // name, no path, no content.
      trackTransfer({
        direction: event.transfer.direction === "incoming" ? "in" : "out",
        ok: event.ok,
        cancelled: userStopped,
        size: Number(event.size ?? event.transfer.size ?? 0),
        mimeType: event.mimeType ?? null,
      });
      updateFileItem(itemId, {
        status: event.ok ? "completed" : status === "cancelled" ? "cancelled" : status === "rejected" ? "rejected" : "failed",
        progress: event.ok ? 1 : undefined,
        error: event.ok || userStopped ? null : event.message,
        saved,
        eta: null,
        speed: undefined,
      });
      if (!event.ok && !userStopped && event.transfer.direction === "incoming") {
        Alert.alert("Couldn't save file", event.message || "The transfer did not complete.");
      }
    }
    samples.current.delete(event.transfer.id);
    verifiedIds.current.delete(event.transfer.id);
    setSending(false);
  });

  const openSaved = useCallback(
    (file: SavedFileInfo) => {
      const result = native.openReceivedFile(file.contentUri, file.mimeType);
      if (result === "no_app") {
        Alert.alert(
          "No app to open this",
          `Nothing on this device can open ${file.displayName}. It is saved at ${file.fullLocation}.`,
        );
      } else if (result === "invalid") {
        Alert.alert("File unavailable", "The file may have been moved or deleted.");
      }
    },
    [native],
  );

  const shareSaved = useCallback(
    (file: SavedFileInfo) => {
      const result = native.shareReceivedFile(file.contentUri, file.mimeType);
      if (result === "no_app") {
        Alert.alert("Couldn't share", "No app is available to share this file.");
      } else if (result === "invalid") {
        Alert.alert("File unavailable", "The file may have been moved or deleted.");
      }
    },
    [native],
  );

  const sendText = useCallback(() => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    try {
      native.sendText(text);
    } catch (e: any) {
      Alert.alert("Send failed", e?.message ?? "Could not send text.");
    }
  }, [draft, native]);

  const pickAndSendFile = useCallback(async () => {
    if (sending) return;
    try {
      const { File } = await import("expo-file-system");
      const picked = await File.pickFileAsync();
      if (picked.canceled || !picked.result) return;
      const file = picked.result;
      const name = String(file.name || "file");
      const size = Number(file.size ?? 0);
      const uri = String(file.uri ?? "");
      if (!uri) throw new Error("Could not open the chosen file.");
      const itemId = `f-out-${Date.now()}`;
      pendingOutgoing.current = itemId;
      setSending(true);
      pushItem({
        kind: "file",
        id: itemId,
        name,
        size,
        direction: "outgoing",
        status: "offered",
        progress: 0,
      });
      // sendFile accepts a local file path or a content:// URI and runs async; completion
      // arrives via onTransferComplete (Delivered only after the receiver acknowledges).
      native.sendFile(uri, name);
    } catch (e: any) {
      pendingOutgoing.current = null;
      setSending(false);
      if (e?.name !== "NoFileChosenError") {
        Alert.alert("Send failed", e?.message ?? "Could not pick file.");
      }
    }
  }, [native, pushItem, sending]);

  const acceptOffer = useCallback(async () => {
    if (!offer) return;

    // Legacy Android (API 24-28) cannot write to public Downloads without this grant.
    // Refuse rather than silently saving somewhere the user cannot find.
    if (Platform.OS === "android" && Platform.Version <= 28) {
      try {
        const ready = native.isReceiveStorageReady();
        if (!ready) {
          const granted = await PermissionsAndroid.request(
            PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE,
            {
              title: "Allow saving files",
              message: "HWB Link needs this to save received files to Downloads / HWB Link.",
              buttonPositive: "Allow",
              buttonNegative: "Cancel",
            },
          );
          if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
            Alert.alert(
              "Can't save the file",
              "Storage permission was denied, so this file can't be saved to Downloads. Allow storage access and try again.",
            );
            return;
          }
        }
      } catch {
        // Fall through: the native side reports a real failure if the write is refused.
      }
    }

    const itemId = `f-in-${offer.id}`;
    transferItems.current.set(offer.id, itemId);
    pushItem({
      kind: "file",
      id: itemId,
      name: offer.name,
      size: offer.size,
      direction: "incoming",
      status: "active",
      progress: 0,
      transferred: 0,
    });
    native.acceptFile(offer.id);
    setOffer(null);
  }, [native, offer, pushItem]);

  const rejectOffer = useCallback(() => {
    if (!offer) return;
    native.rejectFile(offer.id);
    setOffer(null);
  }, [native, offer]);

  useEffect(() => {
    listRef.current?.scrollToEnd({ animated: true });
  }, [items]);

  // Remove partial/pending records left by a previous crash. Never touches finished files.
  useEffect(() => {
    try {
      native.cleanupStaleReceives();
    } catch {
      // Non-fatal: the next successful receive is unaffected.
    }
  }, [native]);

  return (
    <View style={styles.root}>
      <View style={[styles.connBar, { backgroundColor: colors.clean + "1a" }]}>
        <Feather name="monitor" size={16} color={colors.clean} />
        <Text style={[styles.connText, { color: colors.clean }]}>Connected to {host}</Text>
        <View style={styles.connDot} />
      </View>

      <ScrollView ref={listRef} style={styles.chat} contentContainerStyle={styles.chatContent}>
        {items.length === 0 ? (
          <View style={styles.empty}>
            <Feather name="message-square" size={30} color={colors.mutedForeground} />
            <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
              Send a message or a file. Everything is end-to-end encrypted and pinned to this PC.
            </Text>
          </View>
        ) : null}
        {items.map((it) =>
          it.kind === "text" ? (
            <View key={it.id} style={[styles.bubbleRow, it.direction === "outgoing" ? styles.rowEnd : styles.rowStart]}>
              <View style={[styles.bubble, { backgroundColor: it.direction === "outgoing" ? colors.primary : colors.card, borderColor: colors.border }]}>
                <Text style={[styles.bubbleText, { color: it.direction === "outgoing" ? colors.primaryForeground : colors.foreground }]}>
                  {it.text}
                </Text>
                {it.direction === "outgoing" ? (
                  <Text style={[styles.bubbleMeta, { color: colors.primaryForeground }]}>
                    {it.delivered ? "Delivered" : "Sent"}
                  </Text>
                ) : null}
              </View>
            </View>
          ) : (
            <View key={it.id} style={[styles.bubbleRow, it.direction === "outgoing" ? styles.rowEnd : styles.rowStart]}>
              {it.saved ? (
                <ReceivedFileCard file={it.saved} colors={colors} onOpen={openSaved} onShare={shareSaved} />
              ) : (
                <View style={[styles.fileBubble, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <Feather name={it.direction === "outgoing" ? "upload" : "download"} size={18} color={colors.primary} />
                  <View style={styles.fileBody}>
                    <Text style={[styles.fileName, { color: colors.foreground }]} numberOfLines={1}>{it.name}</Text>
                    <Text style={[styles.fileMeta, { color: colors.mutedForeground }]}>
                      {formatBytes(it.size)} · {stageLabel(it)}
                    </Text>
                    {it.status === "active" ? (
                      <>
                        <View style={[styles.progressTrack, { backgroundColor: colors.muted }]}>
                          <View
                            style={[
                              styles.progressFill,
                              { backgroundColor: colors.primary, width: `${Math.round((it.progress || 0) * 100)}%` },
                            ]}
                          />
                        </View>
                        <Text style={[styles.fileStats, { color: colors.mutedForeground }]}>
                          {formatBytes(it.transferred ?? 0)} / {formatBytes(it.size)}
                          {" · "}
                          {Math.round((it.progress || 0) * 100)}%
                          {it.speed ? ` · ${formatBytes(it.speed)}/s` : ""}
                          {it.eta != null ? ` · ${formatEta(it.eta)}` : ""}
                        </Text>
                      </>
                    ) : null}
                    {it.error ? <Text style={[styles.fileError, { color: colors.destructive }]}>{it.error}</Text> : null}
                  </View>
                </View>
              )}
            </View>
          ),
        )}
      </ScrollView>

      {offer ? (
        <View style={[styles.offer, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Feather name="download" size={20} color={colors.primary} />
          <View style={styles.offerBody}>
            <Text style={[styles.offerName, { color: colors.foreground }]} numberOfLines={1}>Incoming file</Text>
            <Text style={[styles.offerMeta, { color: colors.mutedForeground }]} numberOfLines={1}>
              {offer.name}
            </Text>
            <Text style={[styles.offerMeta, { color: colors.mutedForeground }]} numberOfLines={1}>
              {formatBytes(offer.size)} · From {offer.remoteName}
            </Text>
          </View>
          <Pressable style={[styles.offerBtn, { backgroundColor: colors.primary }]} onPress={acceptOffer}>
            <Text style={[styles.offerBtnText, { color: colors.primaryForeground }]}>Accept</Text>
          </Pressable>
          <Pressable style={[styles.offerBtn, { backgroundColor: colors.muted }]} onPress={rejectOffer}>
            <Text style={[styles.offerBtnText, { color: colors.foreground }]}>Decline</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={[styles.composer, { backgroundColor: colors.toolbar, borderTopColor: colors.border }]}>
        <Pressable style={[styles.attach, { backgroundColor: colors.secondary }]} onPress={pickAndSendFile} disabled={sending}>
          <Feather name="paperclip" size={20} color={sending ? colors.mutedForeground : colors.secondaryForeground} />
        </Pressable>
        <View style={[styles.inputWrap, { backgroundColor: colors.muted, borderColor: colors.border }]}>
          <TextInput
            style={[styles.input, { color: colors.foreground }]}
            value={draft}
            onChangeText={setDraft}
            placeholder="Message"
            placeholderTextColor={colors.mutedForeground}
            multiline
            onSubmitEditing={sendText}
          />
        </View>
        <Pressable style={[styles.send, { backgroundColor: draft.trim() ? colors.primary : colors.muted }]} onPress={sendText} disabled={!draft.trim()}>
          <Feather name="send" size={18} color={draft.trim() ? colors.primaryForeground : colors.mutedForeground} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  connBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 18, paddingVertical: 10 },
  connText: { fontSize: 13, fontFamily: FONT.semibold, flex: 1 },
  connDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#22c55e" },
  chat: { flex: 1 },
  chatContent: { padding: 16, gap: 10, paddingBottom: 20 },
  empty: { alignItems: "center", justifyContent: "center", gap: 10, padding: 30, paddingTop: 80 },
  emptyText: { fontSize: 13, textAlign: "center", lineHeight: 19 },
  bubbleRow: { flexDirection: "row" },
  rowEnd: { justifyContent: "flex-end" },
  rowStart: { justifyContent: "flex-start" },
  bubble: { maxWidth: "78%", borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  bubbleText: { fontSize: 14, lineHeight: 19 },
  bubbleMeta: { fontSize: 10, opacity: 0.8, textAlign: "right" },
  fileBubble: { maxWidth: "82%", borderRadius: 16, borderWidth: 1, padding: 12, flexDirection: "row", gap: 10, alignItems: "center" },
  fileBody: { flex: 1, gap: 4 },
  fileName: { fontSize: 13, fontFamily: FONT.semibold },
  fileMeta: { fontSize: 11 },
  progressTrack: { height: 4, borderRadius: 2, marginTop: 4, overflow: "hidden" },
  progressFill: { height: 4, borderRadius: 2 },
  fileError: { fontSize: 11 },
  fileStats: { fontSize: 10.5, fontVariant: ["tabular-nums"] },
  offer: { flexDirection: "row", alignItems: "center", gap: 10, margin: 12, padding: 12, borderRadius: 14, borderWidth: 1 },
  offerBody: { flex: 1, gap: 2 },
  offerName: { fontSize: 13, fontFamily: FONT.semibold },
  offerMeta: { fontSize: 11 },
  offerBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  offerBtnText: { fontSize: 12, fontFamily: FONT.semibold },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 10, padding: 12 },
  attach: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  inputWrap: { flex: 1, borderRadius: 14, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 8 },
  input: { fontSize: 14, minHeight: 24, maxHeight: 100, ...mono },
  send: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
