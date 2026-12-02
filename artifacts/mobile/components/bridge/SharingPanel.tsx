import { Feather } from "@expo/vector-icons";
import React, { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  IncomingPayload,
} from "./useTransfers";
import { TransferRow, type TransferView } from "./TransferRow";
import {
  FileTooLargeError,
  NoFileChosenError,
  pickFileForSending,
  saveReceivedFile,
} from "./transferFiles";
import { humanBytes } from "./transferFormat";

type Props = {
  /** Only meaningful when the session is open. */
  connected: boolean;
  rows: TransferView[];
  tint: string;
  border: string;
  text: string;
  muted: string;
  danger: string;
  /** Hands base64 to the host, which offers the file over the pinned channel. */
  onOfferFile: (file: { name: string; mime: string; base64: string }) => Promise<unknown>;
  onAccept: (id: string) => void;
  onDecline: (id: string) => void;
  onCancel: (id: string) => void;
  /** Looks up the verified payload for a completed incoming transfer. */
  getPayload: (id: string) => IncomingPayload | null;
  onPayloadSaved: (id: string) => void;
  onNotice: (tone: "info" | "warn" | "error", message: string) => void;
};

/**
 * The sharing panel: one list, one button, per-row controls.
 *
 * Deliberately flat. Every row shows name, size, a progress bar, live speed and
 * ETA, and exactly the buttons that are valid in its current state, so there is
 * no separate "transfers screen" to navigate to and nothing to learn.
 */
export function SharingPanel({
  connected,
  rows,
  tint,
  border,
  text,
  muted,
  danger,
  onOfferFile,
  onAccept,
  onDecline,
  onCancel,
  getPayload,
  onPayloadSaved,
  onNotice,
}: Props) {
  const [busy, setBusy] = useState(false);

  const activeCount = useMemo(
    () =>
      rows.filter(
        (r) => r.state === "sending" || r.state === "receiving" || r.state === "verifying"
      ).length,
    [rows]
  );

  const handlePick = useCallback(async () => {
    if (!connected || busy) return;
    setBusy(true);
    try {
      const picked = await pickFileForSending();
      await onOfferFile({ name: picked.name, mime: picked.mime, base64: picked.base64 });
      onNotice("info", `Offered "${picked.name}" (${humanBytes(picked.size)})`);
    } catch (error) {
      if (error instanceof NoFileChosenError) return;
      if (error instanceof FileTooLargeError) {
        onNotice("warn", error.message);
        return;
      }
      onNotice("error", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [busy, connected, onNotice, onOfferFile]);

  const handleSave = useCallback(
    async (transfer: TransferView) => {
      const payload = getPayload(transfer.id);
      if (!payload) {
        onNotice("warn", "Those bytes are no longer in memory. Ask the other device to resend.");
        return;
      }
      try {
        const saved = await saveReceivedFile({ name: transfer.name, base64: payload.base64 });
        onPayloadSaved(transfer.id);
        onNotice("info", `Saved ${humanBytes(saved.size)} to ${saved.uri}`);
      } catch (error) {
        onNotice("error", `Could not save: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [getPayload, onNotice, onPayloadSaved]
  );

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: text }]}>Shares</Text>
          <Text style={[styles.sub, { color: muted }]}>
            {connected
              ? activeCount > 0
                ? `${activeCount} transfer${activeCount === 1 ? "" : "s"} running`
                : "Files go straight to the other device. Nothing is uploaded."
              : "Connect first, then send or receive files."}
          </Text>
        </View>
        {activeCount > 0 ? <ActivityIndicator size="small" color={tint} /> : null}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !connected || busy }}
        disabled={!connected || busy}
        onPress={handlePick}
        style={[
          styles.pick,
          {
            borderColor: connected ? tint : border,
            opacity: connected ? 1 : 0.45,
            backgroundColor: "rgba(255,255,255,0.03)",
          },
        ]}
      >
        {busy ? (
          <ActivityIndicator size="small" color={tint} />
        ) : (
          <Feather name="upload" size={15} color={connected ? tint : muted} />
        )}
        <Text style={[styles.pickText, { color: connected ? text : muted }]}>
          {busy ? "Reading file\u2026" : "Choose a file to send"}
        </Text>
      </Pressable>

      {rows.length === 0 ? (
        <Text style={[styles.empty, { color: muted }]}>
          No transfers yet. Files you send or receive will appear here with live
          progress, speed and size.
        </Text>
      ) : (
        <View style={{ marginTop: 4 }}>
          {rows.map((row) => (
            <TransferRow
              key={`${row.direction}:${row.id}`}
              transfer={row}
              tint={tint}
              border={border}
              text={text}
              muted={muted}
              onAccept={onAccept}
              onDecline={onDecline}
              onCancel={onCancel}
              onSave={handleSave}
            />
          ))}
        </View>
      )}

      {connected ? null : (
        <View style={[styles.note, { borderColor: border }]}>
          <Feather name="lock" size={12} color={muted} />
          <Text style={[styles.noteText, { color: muted }]}>
            Transfer happens over the same verified, encrypted channel as text.
            Nothing is relayed through a server.
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 22 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 },
  title: { fontSize: 15, fontWeight: "700" },
  sub: { fontSize: 11, marginTop: 2, lineHeight: 15 },
  pick: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderRadius: 12,
    paddingVertical: 13,
  },
  pickText: { fontSize: 13, fontWeight: "600" },
  empty: { fontSize: 11, lineHeight: 16, marginTop: 12 },
  note: {
    flexDirection: "row",
    gap: 7,
    alignItems: "flex-start",
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginTop: 12,
  },
  noteText: { fontSize: 10.5, lineHeight: 15, flex: 1 },
});
