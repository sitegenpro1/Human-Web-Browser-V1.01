import { Feather } from "@expo/vector-icons";
import { useEventListener } from "expo";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";

import { HumanBridgePairingFlow } from "@/components/human-bridge/HumanBridgePairingFlow";
import { HumanBridgeQrScanner } from "@/components/human-bridge/HumanBridgeQrScanner";
import { HumanBridgeSession } from "@/components/human-bridge/HumanBridgeSession";
import { HumanBridgeSharing } from "@/components/human-bridge/HumanBridgeSharing";
import { HumanBridgeTrustedDevices } from "@/components/human-bridge/HumanBridgeTrustedDevices";
import { FONT, mono, shortFingerprint } from "@/components/human-bridge/bridgeStyles";
import {
  getHumanBridgeClient,
  type PairingErrorEvent,
  type PairingState,
  type TrustedDevice,
} from "@/modules/human-bridge-client";
import { trackPairFailed, trackPaired } from "@/lib/analytics";
import { useColors } from "@/hooks/useColors";

type Phase = "overview" | "scanning" | "pairing" | "session";

/** Maps a protocol error code to a coarse, non-identifying analytics reason. */
function pairFailReason(code?: number | null): string {
  switch (code) {
    case 0x0101:
      return "expired";
    case 0x0102:
    case 0x0103:
      return "invalid_qr";
    case 0x0104:
    case 0x0105:
      return "denied";
    default:
      return "unknown";
  }
}

/**
 * Human Bridge overview (Phase 1: secure pairing only — no live transfer).
 *
 * The native module owns the TLS-pinned connection, binary framing, Keystore
 * crypto and the pairing state machine; this screen drives UI only and never
 * sees secret material. All statuses reflect the real native state — nothing is
 * faked (in particular, no live connection is claimed after pairing closes).
 */
export default function HumanBridgeScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const native = getHumanBridgeClient();
  const topPad = Platform.OS === "web" ? 67 : insets.top;

  if (!native) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background, paddingTop: topPad + 8 }]}>
        <Header colors={colors} onBack={() => router.back()} />
        <View style={styles.missing}>
          <Feather name="alert-circle" size={26} color={colors.mutedForeground} />
          <Text style={[styles.missingTitle, { color: colors.foreground }]}>HWB Link unavailable</Text>
          <Text style={[styles.missingText, { color: colors.mutedForeground }]}>
            Pairing requires the Android app with the HWB Link module installed.
          </Text>
        </View>
      </View>
    );
  }

  // All hooks live in the inner component so they run unconditionally.
  return <HumanBridgeOverview native={native} />;
}

function HumanBridgeOverview({ native }: { native: NonNullable<ReturnType<typeof getHumanBridgeClient>> }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>("overview");
  const [identity, setIdentity] = useState<{ fingerprint: string; deviceName: string } | null>(null);
  const [trusted, setTrusted] = useState<TrustedDevice[]>([]);
  const [pairState, setPairState] = useState<PairingState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [host, setHost] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<number | null>(null);
  const [paired, setPaired] = useState(false);
  const [connectedHost, setConnectedHost] = useState<string | null>(null);
  const pairingStarted = useRef(false);

  const topPad = Platform.OS === "web" ? 67 : insets.top;

  const refreshTrusted = useCallback(() => {
    setTrusted(native.getTrustedDevices());
  }, [native]);

  useEffect(() => {
    let cancelled = false;
    native
      .getDeviceIdentity()
      .then((id) => {
        if (!cancelled) setIdentity(id);
      })
      .catch(() => {});
    refreshTrusted();
    return () => {
      cancelled = true;
    };
  }, [native, refreshTrusted]);

  // Reset to a clean overview whenever the pairing reaches a terminal state.
  const backToOverview = useCallback(() => {
    pairingStarted.current = false;
    setPaired(false);
    setPairState("idle");
    setMessage(null);
    setHost(null);
    setErrorCode(null);
    setPhase("overview");
    refreshTrusted();
  }, [refreshTrusted]);

  const startPairing = useCallback(
    (qrJson: string) => {
      if (pairingStarted.current) return;
      pairingStarted.current = true;
      setPaired(false);
      setMessage(null);
      setErrorCode(null);
      setPairState("connecting");
      setPhase("pairing");
      native
        .startPairing(qrJson, identity?.deviceName ?? "")
        .then(() => refreshTrusted())
        .catch(() => {
          // Terminal UI is driven by onError / onState events.
        });
    },
    [native, identity?.deviceName, refreshTrusted],
  );

  const handleScan = useCallback(
    (qrJson: string) => {
      startPairing(qrJson);
    },
    [startPairing],
  );
  useEventListener(native, "onState", (event: { state: PairingState; message?: string }) => {
    setPairState(event.state);
    if (event.state === "connected") {
      setPaired(true);
      trackPaired();
    }
    setMessage(event.message ?? null);
  });

  useEventListener(native, "onApprovalRequired", (event: { host: string }) => {
    setHost(event.host);
  });

  useEventListener(native, "onError", (event: PairingErrorEvent) => {
    setErrorCode(event.code ?? null);
    setMessage(event.message);
    trackPairFailed(pairFailReason(event.code));
  });

  useEventListener(native, "onTrustedDevicesChanged", () => {
    refreshTrusted();
  });

  // On a successful session establishment, move to the live-session UI.
  useEventListener(native, "onConnection", (event: { status: string; host?: string }) => {
    if (event.status === "connected") {
      setConnectedHost(event.host ?? host ?? "PC");
      setPhase("session");
    }
  });

  const endSession = useCallback(() => {
    native.disconnect();
    setConnectedHost(null);
    setPhase("overview");
    refreshTrusted();
  }, [native, refreshTrusted]);

  if (phase === "scanning") {
    return (
      <View style={styles.flex}>
        <HumanBridgeQrScanner onScanned={handleScan} onCancel={backToOverview} />
      </View>
    );
  }

  if (phase === "pairing") {
    return (
      <View style={[styles.root, { backgroundColor: colors.background, paddingTop: topPad + 8 }]}>
        <Header colors={colors} onBack={backToOverview} />
        <HumanBridgePairingFlow
          state={pairState}
          message={message}
          host={host}
          errorCode={errorCode}
          paired={paired}
          onApprove={() => native.approvePairing()}
          onDecline={() => {
            native.declinePairing();
            backToOverview();
          }}
          onCancel={() => {
            native.disconnect();
            backToOverview();
          }}
          onDone={backToOverview}
          onRescan={() => {
            pairingStarted.current = false;
            setPaired(false);
            setPairState("idle");
            setErrorCode(null);
            setMessage(null);
            setPhase("scanning");
          }}
        />
      </View>
    );
  }

  if (phase === "session" && connectedHost) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background, paddingTop: topPad + 8 }]}>
        <Header colors={colors} onBack={endSession} />
        <HumanBridgeSession
          native={native}
          host={connectedHost}
          onDisconnected={() => {
            setConnectedHost(null);
            setPhase("overview");
            refreshTrusted();
          }}
        />
      </View>
    );
  }

  // ---- Overview ----
  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { paddingTop: topPad + 8, backgroundColor: colors.toolbar, borderBottomColor: colors.border }]}>
        <Pressable hitSlop={12} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })} onPress={() => router.back()}>
          <Feather name="arrow-left" size={22} color={colors.foreground} />
        </Pressable>
        <View style={styles.headerTitle}>
          <Text style={[styles.title, { color: colors.foreground }]}>HWB Link</Text>
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>Phone ↔ PC, privately</Text>
        </View>
        <View style={[styles.statusPill, { backgroundColor: trusted.length > 0 ? colors.clean + "22" : colors.muted }]}>
          <Feather name="shield" size={13} color={trusted.length > 0 ? colors.clean : colors.mutedForeground} />
          <Text style={[styles.statusPillText, { color: trusted.length > 0 ? colors.clean : colors.mutedForeground }]}>
            {trusted.length > 0 ? `${trusted.length} trusted` : "Not paired"}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Branding / hero */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.heroHead}>
            <View style={[styles.heroIcon, { backgroundColor: colors.primary }]}>
              <Feather name="link" size={24} color={colors.primaryForeground} />
            </View>
            <View style={styles.heroText}>
              <Text style={[styles.heroTitle, { color: colors.foreground }]}>Connect this phone to your PC</Text>
              <Text style={[styles.heroDetail, { color: colors.mutedForeground }]}>
                A direct, end-to-end encrypted link over your own Wi-Fi. Nothing touches the cloud — the connection is
                pinned to your PC's unique fingerprint.
              </Text>
            </View>
          </View>

          <Pressable
            style={[styles.primaryBtn, { backgroundColor: colors.primary }]}
            onPress={() => setPhase("scanning")}
          >
            <Feather name="maximize" size={18} color={colors.primaryForeground} />
            <Text style={[styles.primaryBtnText, { color: colors.primaryForeground }]}>Connect to PC</Text>
          </Pressable>
          <Text style={[styles.btnHint, { color: colors.mutedForeground }]}>Scan the QR code shown by HWB Link on your PC</Text>
        </View>

        {/* Setup steps */}
        <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>Set up</Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Step n={1} icon="monitor" title="Open HWB Link on your PC" text="Start the Windows companion and choose Pair a device." colors={colors} />
          <Sep colors={colors} />
          <Step n={2} icon="wifi" title="Use the same Wi-Fi" text="PC and phone must be on the same private network (not guest or public)." colors={colors} />
          <Sep colors={colors} />
          <Step n={3} icon="maximize" title="Scan the QR code" text="Tap Connect to PC and scan. Approve on both devices." colors={colors} />
        </View>

        {/* Trusted devices */}
        <View style={styles.sectionHead}>
          <Text style={[styles.sectionLabel, { color: colors.mutedForeground, marginBottom: 0 }]}>Trusted PCs</Text>
        </View>
        <HumanBridgeTrustedDevices
          devices={trusted}
          onOpen={(fp) => router.push({ pathname: "/human-bridge-device", params: { fingerprint: fp } } as any)}
        />

        {/* This device */}
        {identity ? (
          <View style={[styles.deviceRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[styles.icon, { backgroundColor: colors.secondary }]}>
              <Feather name="smartphone" size={16} color={colors.secondaryForeground} />
            </View>
            <View style={styles.deviceText}>
              <Text style={[styles.deviceLabel, { color: colors.mutedForeground }]}>This phone</Text>
              <Text style={[styles.deviceValue, { color: colors.foreground }]} numberOfLines={1}>
                {identity.deviceName} · {shortFingerprint(identity.fingerprint)}
              </Text>
            </View>
          </View>
        ) : null}

        {/* Sharing */}
        <HumanBridgeSharing />

        {/* Security */}
        <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>Security</Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <SecurityRow icon="lock" title="Encrypted & pinned" text="Traffic is end-to-end encrypted and locked to your PC's certificate fingerprint." colors={colors} />
          <Sep colors={colors} />
          <SecurityRow icon="check-circle" title="You approve every PC" text="Nothing pairs automatically — both the PC and this phone must approve." colors={colors} />
          <Sep colors={colors} />
          <SecurityRow icon="wifi-off" title="Local only" text="Works only on your private network. No cloud, no relay, no public internet pairing." colors={colors} />
        </View>

        {/* Troubleshooting */}
        <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>Troubleshooting</Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <SecurityRow icon="wifi" title="Can't connect?" text="Confirm both devices are on the same private Wi-Fi and that the PC firewall allows HWB Link." colors={colors} />
          <Sep colors={colors} />
          <SecurityRow icon="refresh-cw" title="QR expired" text="Pairing codes are single-use and short-lived. Generate a fresh QR on the PC." colors={colors} />
          <Sep colors={colors} />
          <SecurityRow icon="camera" title="Scanner issues" text="Make sure HWB Link is the only app using the camera, then try again." colors={colors} />
        </View>
      </ScrollView>
    </View>
  );
}

function Header({ colors, onBack }: { colors: ReturnType<typeof useColors>; onBack: () => void }) {
  return (
    <View style={[styles.header, { backgroundColor: colors.toolbar, borderBottomColor: colors.border }]}>
      <Pressable hitSlop={12} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })} onPress={onBack}>
        <Feather name="arrow-left" size={22} color={colors.foreground} />
      </Pressable>
      <View style={styles.headerTitle}>
        <Text style={[styles.title, { color: colors.foreground }]}>HWB Link</Text>
      </View>
    </View>
  );
}

function Step({ n, icon, title, text, colors }: { n: number; icon: React.ComponentProps<typeof Feather>["name"]; title: string; text: string; colors: ReturnType<typeof useColors> }) {
  return (
    <View style={styles.stepRow}>
      <View style={[styles.stepNum, { backgroundColor: colors.primary + "1a" }]}>
        <Text style={[styles.stepNumText, { color: colors.primary }]}>{n}</Text>
      </View>
      <View style={styles.stepBody}>
        <Text style={[styles.stepTitle, { color: colors.foreground }]}>{title}</Text>
        <Text style={[styles.stepText, { color: colors.mutedForeground }]}>{text}</Text>
      </View>
      <Feather name={icon} size={16} color={colors.mutedForeground} />
    </View>
  );
}

function SecurityRow({ icon, title, text, colors }: { icon: React.ComponentProps<typeof Feather>["name"]; title: string; text: string; colors: ReturnType<typeof useColors> }) {
  return (
    <View style={styles.securityRow}>
      <View style={[styles.icon, { backgroundColor: colors.clean + "1a" }]}>
        <Feather name={icon} size={16} color={colors.clean} />
      </View>
      <View style={styles.stepBody}>
        <Text style={[styles.stepTitle, { color: colors.foreground }]}>{title}</Text>
        <Text style={[styles.stepText, { color: colors.mutedForeground }]}>{text}</Text>
      </View>
    </View>
  );
}

function Sep({ colors }: { colors: ReturnType<typeof useColors> }) {
  return <View style={[styles.sep, { backgroundColor: colors.border }]} />;
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: "#000" },
  root: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 18, paddingBottom: 14 },
  headerTitle: { flex: 1, gap: 2 },
  title: { fontSize: 19, fontFamily: FONT.bold },
  subtitle: { fontSize: 12, fontFamily: FONT.regular },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12 },
  statusPillText: { fontSize: 11, fontFamily: FONT.semibold },
  content: { padding: 20, gap: 18, paddingBottom: 40 },
  card: { borderRadius: 18, borderWidth: 1, padding: 18, gap: 12 },
  heroHead: { flexDirection: "row", gap: 14, alignItems: "flex-start" },
  heroIcon: { width: 48, height: 48, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  heroText: { flex: 1, gap: 6 },
  heroTitle: { fontSize: 17, fontFamily: FONT.bold, lineHeight: 23 },
  heroDetail: { fontSize: 13, fontFamily: FONT.regular, lineHeight: 19 },
  primaryBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 15, borderRadius: 14, marginTop: 4 },
  primaryBtnText: { fontSize: 16, fontFamily: FONT.semibold },
  btnHint: { fontSize: 11, fontFamily: FONT.regular, textAlign: "center" },
  sectionLabel: { fontSize: 10, fontFamily: FONT.bold, textTransform: "uppercase", letterSpacing: 1.2, marginLeft: 4, marginBottom: 8 },
  sectionHead: { marginTop: 4 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  stepNum: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  stepNumText: { fontSize: 12, fontFamily: FONT.bold },
  stepBody: { flex: 1, gap: 2 },
  stepTitle: { fontSize: 14, fontFamily: FONT.semibold },
  stepText: { fontSize: 12, fontFamily: FONT.regular, lineHeight: 17 },
  sep: { height: 1, marginVertical: 4, marginLeft: 38 },
  icon: { width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  securityRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  deviceRow: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 16, borderWidth: 1, padding: 14 },
  deviceText: { flex: 1, gap: 2 },
  deviceLabel: { fontSize: 11, fontFamily: FONT.medium, textTransform: "uppercase", letterSpacing: 0.6 },
  deviceValue: { fontSize: 13, fontFamily: FONT.semibold, ...mono },
  missing: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 },
  missingTitle: { fontSize: 17, fontFamily: FONT.bold },
  missingText: { fontSize: 14, fontFamily: FONT.regular, textAlign: "center", lineHeight: 20 },
});
