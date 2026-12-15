import { Feather } from "@expo/vector-icons";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { FONT, mono } from "@/components/human-bridge/bridgeStyles";
import type { PairingState } from "@/modules/human-bridge-client";
import { useColors } from "@/hooks/useColors";

type Props = {
  state: PairingState;
  message: string | null;
  host: string | null;
  errorCode: number | null;
  /** True once the handshake reached `connected` (pairing succeeded) before closing. */
  paired: boolean;
  onApprove: () => void;
  onDecline: () => void;
  onCancel: () => void;
  onDone: () => void;
  onRescan: () => void;
};

/** Ordered handshake steps shown in the stepper. */
const STEPS: { key: string; label: string; states: PairingState[] }[] = [
  { key: "connect", label: "Connect", states: ["connecting"] },
  { key: "tls", label: "Verify", states: ["tls"] },
  { key: "handshake", label: "Handshake", states: ["pairing"] },
  { key: "pc", label: "PC approves", states: ["awaiting_approval"] },
  { key: "phone", label: "You approve", states: ["awaiting_approval"] },
];

/**
 * Full pairing-flow UI covering every documented state.
 *
 * Honest Phase 1 semantics: after `SESSION_ESTABLISHED` the native module closes
 * the transport (there is no live-session consumer yet), so success is shown as
 * "PC trusted / paired", NOT as a live connection. No state is faked.
 */
export function HumanBridgePairingFlow({
  state,
  message,
  host,
  errorCode,
  paired,
  onApprove,
  onDecline,
  onCancel,
  onDone,
  onRescan,
}: Props) {
  const colors = useColors();

  // Terminal outcomes first so a transient `closed` never hides a success/error.
  if (paired && (state === "connected" || state === "closed")) return <Success colors={colors} host={host} onDone={onDone} />;
  if (state === "error") return <Failure colors={colors} message={message} errorCode={errorCode} onRescan={onRescan} onCancel={onCancel} />;
  if (state === "awaiting_approval")
    return <Approval colors={colors} host={host} onApprove={onApprove} onDecline={onDecline} />;

  // In-progress states: connecting / tls / pairing (and a benign closed fallback).
  const stepIndex = currentStep(state);
  return (
    <View style={styles.root}>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[styles.iconWrap, { backgroundColor: colors.primary + "1a" }]}>
          <Feather name="loader" size={26} color={colors.primary} />
        </View>
        <Text style={[styles.title, { color: colors.foreground }]}>{inProgressTitle(state)}</Text>
        <Text style={[styles.detail, { color: colors.mutedForeground }]}>{inProgressDetail(state)}</Text>

        <View style={styles.stepper}>
          {STEPS.map((step, i) => {
            const done = i < stepIndex || paired;
            const active = i === stepIndex && !paired;
            return (
              <View key={step.key} style={styles.stepRow}>
                <View
                  style={[
                    styles.stepDot,
                    {
                      backgroundColor: done || active ? colors.primary : colors.muted,
                      opacity: done || active ? 1 : 0.5,
                    },
                  ]}
                >
                  {done ? (
                    <Feather name="check" size={11} color={colors.primaryForeground} />
                  ) : (
                    <Text style={[styles.stepNum, { color: colors.primaryForeground }]}>{i + 1}</Text>
                  )}
                </View>
                <Text style={[styles.stepLabel, { color: done || active ? colors.foreground : colors.mutedForeground }]}>
                  {step.label}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      <Pressable onPress={onCancel} hitSlop={10} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
        <Text style={[styles.cancelText, { color: colors.mutedForeground }]}>Cancel pairing</Text>
      </Pressable>
    </View>
  );
}

function currentStep(state: PairingState): number {
  switch (state) {
    case "connecting":
      return 0;
    case "tls":
      return 1;
    case "pairing":
      return 2;
    case "awaiting_approval":
      return 4; // PC approved, waiting on the phone
    default:
      return 0;
  }
}

function inProgressTitle(state: PairingState): string {
  if (state === "tls") return "Verifying PC identity";
  if (state === "pairing") return "Pairing with PC";
  return "Connecting to PC";
}

function inProgressDetail(state: PairingState): string {
  if (state === "tls") return "Checking the PC's encrypted certificate fingerprint…";
  if (state === "pairing") return "Running the secure handshake. Approve on the PC if prompted.";
  return "Reaching the PC over your local network…";
}

function Approval({
  colors,
  host,
  onApprove,
  onDecline,
}: {
  colors: ReturnType<typeof useColors>;
  host: string | null;
  onApprove: () => void;
  onDecline: () => void;
}) {
  return (
    <View style={styles.root}>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[styles.iconWrap, { backgroundColor: colors.primary }]}>
          <Feather name="user-check" size={26} color={colors.primaryForeground} />
        </View>
        <Text style={[styles.title, { color: colors.foreground }]}>Approve this PC?</Text>
        <Text style={[styles.detail, { color: colors.mutedForeground }]}>
          {host ?? "This PC"} was verified and wants to pair with this phone. Approve only if you started this from the PC.
        </Text>
      </View>
      <View style={styles.actions}>
        <Pressable style={[styles.btn, styles.decline, { borderColor: colors.border }]} onPress={onDecline}>
          <Text style={[styles.btnText, { color: colors.foreground }]}>Decline</Text>
        </Pressable>
        <Pressable style={[styles.btn, styles.approve, { backgroundColor: colors.primary }]} onPress={onApprove}>
          <Text style={[styles.btnText, { color: colors.primaryForeground }]}>Approve</Text>
        </Pressable>
      </View>
    </View>
  );
}

function Success({ colors, host, onDone }: { colors: ReturnType<typeof useColors>; host: string | null; onDone: () => void }) {
  return (
    <View style={styles.root}>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, borderLeftColor: colors.clean, borderLeftWidth: 4 }]}>
        <View style={[styles.iconWrap, { backgroundColor: colors.clean + "22" }]}>
          <Feather name="check-circle" size={28} color={colors.clean} />
        </View>
        <Text style={[styles.title, { color: colors.foreground }]}>Pairing successful</Text>
        <Text style={[styles.detail, { color: colors.mutedForeground }]}>
          {host ?? "Your PC"} is now a trusted Human Bridge device.
        </Text>
        <View style={[styles.note, { backgroundColor: colors.muted }]}>
          <Feather name="info" size={14} color={colors.mutedForeground} />
          <Text style={[styles.noteText, { color: colors.mutedForeground }]}>
            Files and text travel directly between this phone and your PC, over the same encrypted
            connection. Nothing passes through a server.
          </Text>
        </View>
      </View>
      <Pressable style={[styles.btn, styles.approve, { backgroundColor: colors.primary }]} onPress={onDone}>
        <Text style={[styles.btnText, { color: colors.primaryForeground }]}>Done</Text>
      </Pressable>
    </View>
  );
}

function Failure({
  colors,
  message,
  errorCode,
  onRescan,
  onCancel,
}: {
  colors: ReturnType<typeof useColors>;
  message: string | null;
  errorCode: number | null;
  onRescan: () => void;
  onCancel: () => void;
}) {
  return (
    <View style={styles.root}>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, borderLeftColor: colors.destructive, borderLeftWidth: 4 }]}>
        <View style={[styles.iconWrap, { backgroundColor: colors.destructive + "22" }]}>
          <Feather name="alert-circle" size={28} color={colors.destructive} />
        </View>
        <Text style={[styles.title, { color: colors.foreground }]}>Pairing failed</Text>
        <Text style={[styles.detail, { color: colors.mutedForeground }]}>
          {message ?? "Something went wrong. Generate a fresh QR on the PC and try again."}
        </Text>
        {errorCode != null ? (
          <Text style={[styles.code, { color: colors.mutedForeground }]}>
            Error code {`0x${errorCode.toString(16).padStart(4, "0")}`}
          </Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        <Pressable style={[styles.btn, styles.decline, { borderColor: colors.border }]} onPress={onCancel}>
          <Text style={[styles.btnText, { color: colors.foreground }]}>Close</Text>
        </Pressable>
        <Pressable style={[styles.btn, styles.approve, { backgroundColor: colors.primary }]} onPress={onRescan}>
          <Text style={[styles.btnText, { color: colors.primaryForeground }]}>Scan again</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: 20, justifyContent: "center", gap: 22 },
  card: { borderRadius: 18, borderWidth: 1, padding: 24, alignItems: "center", gap: 12 },
  iconWrap: { width: 58, height: 58, borderRadius: 29, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 20, fontFamily: FONT.bold, textAlign: "center" },
  detail: { fontSize: 14, fontFamily: FONT.regular, lineHeight: 20, textAlign: "center" },
  code: { fontSize: 12, fontFamily: FONT.medium, ...mono },
  note: { flexDirection: "row", gap: 8, padding: 12, borderRadius: 10, alignItems: "flex-start", marginTop: 4 },
  noteText: { flex: 1, fontSize: 12, fontFamily: FONT.regular, lineHeight: 17 },
  stepper: { width: "100%", gap: 10, marginTop: 8 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  stepDot: { width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  stepNum: { fontSize: 11, fontFamily: FONT.bold },
  stepLabel: { fontSize: 13, fontFamily: FONT.medium },
  actions: { flexDirection: "row", gap: 12 },
  btn: { flex: 1, paddingVertical: 14, borderRadius: 12, alignItems: "center" },
  approve: {},
  decline: { borderWidth: 1 },
  btnText: { fontSize: 16, fontFamily: FONT.semibold },
  cancelText: { fontSize: 14, fontFamily: FONT.medium, textAlign: "center", padding: 8 },
});
