import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";

import { humanBytes, humanEta, humanRate } from "./transferFormat";

/** One transfer as reported by the engine's `transfer` and `file-offer` events. */
export type TransferView = {
  id: string;
  direction: "in" | "out";
  name: string;
  size: number;
  mime?: string | null;
  bytes: number;
  percent: number;
  speed: number;
  etaMs: number | null;
  state: string;
  error?: string | null;
};

type Props = {
  transfer: TransferView;
  tint: string;
  border: string;
  text: string;
  muted: string;
  onAccept?: (id: string) => void;
  onDecline?: (id: string) => void;
  onCancel?: (id: string) => void;
  onSave?: (transfer: TransferView) => void;
};

const DONE_STATES = new Set(["done"]);
const DEAD_STATES = new Set(["failed", "rejected", "cancelled"]);

function stateLine(t: TransferView): string {
  const arrow = t.direction === "in" ? "\u2190 from PC" : "\u2192 to PC";
  const state = t.state;

  if (state === "waiting-accept") return `${arrow} \u00b7 ${humanBytes(t.size)} \u00b7 waiting`;
  if (state === "receiving" || state === "sending") {
    const moving = `${humanBytes(t.bytes)} / ${humanBytes(t.size)}`;
    const speed = humanRate(t.speed);
    const eta = t.direction === "out" ? ` \u00b7 eta ${humanEta(t.etaMs)}` : "";
    return `${arrow} \u00b7 ${moving} \u00b7 ${speed}${eta}`;
  }
  if (state === "verifying") return `${arrow} \u00b7 ${humanBytes(t.size)} \u00b7 checking integrity\u2026`;
  if (state === "done") return `${arrow} \u00b7 ${humanBytes(t.size)} \u00b7 complete \u00b7 verified`;
  if (state === "failed") return `${arrow} \u00b7 ${humanBytes(t.size)} \u00b7 failed: ${t.error ?? "unknown"}`;
  if (state === "rejected") return `${arrow} \u00b7 ${humanBytes(t.size)} \u00b7 declined`;
  if (state === "cancelled") return `${arrow} \u00b7 ${humanBytes(t.size)} \u00b7 cancelled`;
  return `${arrow} \u00b7 ${humanBytes(t.size)} \u00b7 ${state}`;
}

function fillColor(t: TransferView, tint: string): string {
  if (DEAD_STATES.has(t.state)) return "#c0563f";
  if (t.state === "waiting-accept") return "#5a5f7a";
  if (DONE_STATES.has(t.state)) return "#4caf7d";
  return tint;
}

export function TransferRow({
  transfer,
  tint,
  border,
  text,
  muted,
  onAccept,
  onDecline,
  onCancel,
  onSave,
}: Props) {
  const percent = Math.max(0, Math.min(100, transfer.percent ?? 0));
  const shown = transfer.state === "done" ? 100 : percent;
  const busy = transfer.state === "receiving" || transfer.state === "sending" || transfer.state === "verifying";

  const canAccept = transfer.direction === "in" && transfer.state === "waiting-accept";
  const canCancel =
    transfer.state === "sending" ||
    transfer.state === "receiving" ||
    transfer.state === "waiting-accept" ||
    transfer.state === "verifying";
  const canSave = transfer.direction === "in" && transfer.state === "done";

  return (
    <View style={[styles.row, { borderColor: border }]}>
      <View style={styles.top}>
        <Text numberOfLines={1} style={[styles.name, { color: text }]}>
          {transfer.name}
        </Text>
        {busy ? <ActivityIndicator size="small" color={tint} /> : null}
      </View>

      <View style={[styles.bar, { backgroundColor: "rgba(255,255,255,0.06)" }]}>
        <View
          style={[
            styles.fill,
            { width: `${shown}%`, backgroundColor: fillColor(transfer, tint) },
          ]}
        />
      </View>

      <Text style={[styles.meta, { color: DEAD_STATES.has(transfer.state) ? "#ff8a8a" : muted }]}>
        {stateLine(transfer)}
      </Text>

      {(canAccept || canCancel || canSave) && (
        <View style={styles.actions}>
          {canAccept && (
            <>
              <Pressable
                accessibilityRole="button"
                onPress={() => onAccept?.(transfer.id)}
                style={[styles.btn, { backgroundColor: tint }]}
              >
                <Text style={styles.btnTextDark}>Accept</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => onDecline?.(transfer.id)}
                style={[styles.btn, styles.ghost, { borderColor: border }]}
              >
                <Text style={[styles.btnText, { color: text }]}>Decline</Text>
              </Pressable>
            </>
          )}
          {canSave && (
            <Pressable
              accessibilityRole="button"
              onPress={() => onSave?.(transfer)}
              style={[styles.btn, styles.ghost, { borderColor: border }]}
            >
              <Text style={[styles.btnText, { color: text }]}>Save</Text>
            </Pressable>
          )}
          {canCancel && (
            <Pressable
              accessibilityRole="button"
              onPress={() => onCancel?.(transfer.id)}
              style={[styles.btn, styles.ghost, { borderColor: "#5a1d1d" }]}
            >
              <Text style={[styles.btnText, { color: "#ff8a8a" }]}>Cancel</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
    backgroundColor: "rgba(255,255,255,0.03)",
  },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  name: { fontSize: 13, fontWeight: "600", flexShrink: 1 },
  bar: { height: 6, borderRadius: 99, marginTop: 8, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 99 },
  meta: { fontSize: 11, marginTop: 7, lineHeight: 15 },
  actions: { flexDirection: "row", gap: 8, marginTop: 10, flexWrap: "wrap" },
  btn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9 },
  ghost: { backgroundColor: "transparent", borderWidth: 1 },
  btnText: { fontSize: 12, fontWeight: "700" },
  btnTextDark: { fontSize: 12, fontWeight: "700", color: "#04140c" },
});
