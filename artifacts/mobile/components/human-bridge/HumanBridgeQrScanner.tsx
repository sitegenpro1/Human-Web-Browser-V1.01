import { BarcodeScanningResult, CameraView, useCameraPermissions } from "expo-camera";
import { Feather } from "@expo/vector-icons";
import React, { useCallback, useRef, useState } from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { FONT } from "@/components/human-bridge/bridgeStyles";
import { checkHumanBridgeQr } from "@/components/human-bridge/qrCheck";
import { useColors } from "@/hooks/useColors";

type Props = {
  /** Called once with a scanned QR string, only after it passes pre-validation. */
  onScanned: (qrJson: string) => void;
  onCancel: () => void;
};

/**
 * Dedicated full-screen Human Bridge QR scanner.
 *
 * - Camera is mounted only while this component is on screen, so the preview
 *   always stops on close / navigate-away (expo-camera allows one preview).
 * - Only QR barcodes are requested, and the decoded string is pre-validated as
 *   a Human Bridge payload before it can trigger anything. Arbitrary QR codes
 *   (URLs, other apps' codes) are rejected and never opened or acted on.
 * - Duplicate scans of the same frame are suppressed.
 * - Secrets in a valid payload (credential, session id, fingerprints) are never
 *   displayed or logged; they are only forwarded to the native module.
 */
export function HumanBridgeQrScanner({ onScanned, onCancel }: Props) {
  const colors = useColors();
  const [permission, requestPermission] = useCameraPermissions();
  const [mountError, setMountError] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [detected, setDetected] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const handled = useRef(false);

  const handleBarcode = useCallback(
    (result: BarcodeScanningResult) => {
      if (handled.current || detected || scanError) return;
      if (result.type !== "qr" || !result.data) return;
      if (!result.data.trim().startsWith("{")) {
        // Not JSON at all — an arbitrary QR (URL, other app's code). Reject fast.
        handled.current = true;
        setScanError("That's not a Human Bridge QR code. Scan the pairing code shown on your PC.");
        return;
      }
      handled.current = true;
      setDetected(true); // show a "detected" loading state and stop scanning

      const raw = result.data;
      const check = checkHumanBridgeQr(raw);
      if (!check.ok) {
        setDetected(false);
        setScanError(check.reason);
        return;
      }
      onScanned(raw);
    },
    [detected, onScanned, scanError],
  );

  const dismissError = useCallback(() => {
    setScanError(null);
    handled.current = false; // re-arm scanning
  }, []);

  const openSystemSettings = () => Linking.openSettings();

  // --- permission states ---
  if (permission == null) {
    return <ScannerMessage icon="camera" title="Preparing camera…" detail="Checking camera permission." colors={colors} onCancel={onCancel} />;
  }

  if (!permission.granted) {
    const permanentlyDenied = permission.canAskAgain === false;
    return (
      <ScannerMessage
        icon="camera-off"
        title="Camera access needed"
        detail={
          permanentlyDenied
            ? "Camera access was previously denied. Enable it in Android Settings to scan the pairing QR code."
            : "Human Bridge uses the camera only to scan the pairing QR code shown on your PC. It never records or uploads video."
        }
        colors={colors}
        onCancel={onCancel}
      >
        {permanentlyDenied ? (
          <ActionButtons
            colors={colors}
            primaryLabel="Open Android Settings"
            onPrimary={openSystemSettings}
            secondaryLabel="Cancel"
            onSecondary={onCancel}
          />
        ) : (
          <ActionButtons
            colors={colors}
            primaryLabel="Allow camera access"
            onPrimary={() => requestPermission()}
            secondaryLabel="Not now"
            onSecondary={onCancel}
          />
        )}
      </ScannerMessage>
    );
  }

  if (mountError) {
    return (
      <ScannerMessage
        icon="alert-triangle"
        title="Camera unavailable"
        detail="The camera couldn't start — it may be in use by another app. Close other camera apps and try again."
        colors={colors}
        onCancel={onCancel}
      >
        <ActionButtons colors={colors} primaryLabel="Try again" onPrimary={() => setMountError(null)} secondaryLabel="Go back" onSecondary={onCancel} />
      </ScannerMessage>
    );
  }

  return (
    <View style={styles.container}>
      <CameraView
        style={styles.camera}
        facing="back"
        enableTorch={torchOn}
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={handleBarcode}
        onMountError={(e) => setMountError(e.message)}
      />

      {/* Viewfinder frame */}
      <View style={styles.overlay} pointerEvents="box-none">
        <View style={styles.topBar}>
          <Pressable hitSlop={12} style={[styles.iconBtn, { backgroundColor: "rgba(0,0,0,0.45)" }]} onPress={onCancel} accessibilityLabel="Close scanner">
            <Feather name="x" size={22} color="#fff" />
          </Pressable>
          <Pressable
            hitSlop={12}
            style={[styles.iconBtn, { backgroundColor: torchOn ? colors.primary : "rgba(0,0,0,0.45)" }]}
            onPress={() => setTorchOn((t) => !t)}
            accessibilityLabel={torchOn ? "Turn off flashlight" : "Turn on flashlight"}
          >
            <Feather name="zap" size={20} color="#fff" />
          </Pressable>
        </View>

        <View style={styles.frameWrap} pointerEvents="none">
          <View style={[styles.frame, { borderColor: detected ? colors.clean : "#fff" }]}>
            <View style={[styles.corner, styles.tl, { borderColor: detected ? colors.clean : colors.primary }]} />
            <View style={[styles.corner, styles.tr, { borderColor: detected ? colors.clean : colors.primary }]} />
            <View style={[styles.corner, styles.bl, { borderColor: detected ? colors.clean : colors.primary }]} />
            <View style={[styles.corner, styles.br, { borderColor: detected ? colors.clean : colors.primary }]} />
          </View>
          <Text style={styles.instruction}>
            {detected ? "QR detected — connecting…" : "Scan the QR code shown by Human Bridge on your PC"}
          </Text>
        </View>

        <View style={styles.bottomBar}>
          {scanError ? (
            <View style={[styles.errorBanner, { backgroundColor: colors.destructive }]}>
              <Feather name="alert-circle" size={16} color={colors.destructiveForeground} />
              <Text style={[styles.errorText, { color: colors.destructiveForeground }]}>{scanError}</Text>
              <Pressable hitSlop={8} onPress={dismissError} accessibilityLabel="Dismiss and rescan">
                <Feather name="x" size={16} color={colors.destructiveForeground} />
              </Pressable>
            </View>
          ) : (
            <View style={[styles.hint, { backgroundColor: "rgba(0,0,0,0.5)" }]}>
              <Feather name="wifi" size={14} color="#fff" />
              <Text style={styles.hintText}>PC and phone must be on the same private Wi-Fi</Text>
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

function ScannerMessage({
  icon,
  title,
  detail,
  colors,
  onCancel,
  children,
}: {
  icon: React.ComponentProps<typeof Feather>["name"];
  title: string;
  detail: string;
  colors: ReturnType<typeof useColors>;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  return (
    <View style={[styles.messageWrap, { backgroundColor: colors.background }]}>
      <View style={[styles.messageCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[styles.msgIcon, { backgroundColor: colors.primary + "1a" }]}>
          <Feather name={icon} size={24} color={colors.primary} />
        </View>
        <Text style={[styles.msgTitle, { color: colors.foreground }]}>{title}</Text>
        <Text style={[styles.msgDetail, { color: colors.mutedForeground }]}>{detail}</Text>
        {children}
      </View>
      <Pressable onPress={onCancel} hitSlop={10} accessibilityLabel="Close scanner">
        <Text style={[styles.msgCancel, { color: colors.mutedForeground }]}>Close</Text>
      </Pressable>
    </View>
  );
}

function ActionButtons({
  colors,
  primaryLabel,
  onPrimary,
  secondaryLabel,
  onSecondary,
}: {
  colors: ReturnType<typeof useColors>;
  primaryLabel: string;
  onPrimary: () => void;
  secondaryLabel: string;
  onSecondary: () => void;
}) {
  return (
    <View style={styles.actionCol}>
      <Pressable style={[styles.primaryBtn, { backgroundColor: colors.primary }]} onPress={onPrimary}>
        <Text style={[styles.primaryBtnText, { color: colors.primaryForeground }]}>{primaryLabel}</Text>
      </Pressable>
      <Pressable onPress={onSecondary} hitSlop={8}>
        <Text style={[styles.secondaryBtnText, { color: colors.mutedForeground }]}>{secondaryLabel}</Text>
      </Pressable>
    </View>
  );
}

const FRAME = 240;
const CORNER = 34;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#000" },
  camera: { flex: 1 },
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "space-between",
  },
  topBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: Platform.OS === "android" ? 48 : 56,
  },
  iconBtn: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
  frameWrap: { alignItems: "center", gap: 22, paddingBottom: 40 },
  frame: { width: FRAME, height: FRAME, borderRadius: 18, borderWidth: 1, borderColor: "rgba(255,255,255,0.25)" },
  corner: { position: "absolute", width: CORNER, height: CORNER, borderWidth: 3 },
  tl: { top: -2, left: -2, borderTopLeftRadius: 18, borderRightWidth: 0, borderBottomWidth: 0 },
  tr: { top: -2, right: -2, borderTopRightRadius: 18, borderLeftWidth: 0, borderBottomWidth: 0 },
  bl: { bottom: -2, left: -2, borderBottomLeftRadius: 18, borderRightWidth: 0, borderTopWidth: 0 },
  br: { bottom: -2, right: -2, borderBottomRightRadius: 18, borderLeftWidth: 0, borderTopWidth: 0 },
  instruction: {
    color: "#fff",
    fontSize: 14,
    fontFamily: FONT.medium,
    textAlign: "center",
    paddingHorizontal: 32,
    lineHeight: 20,
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 6,
  },
  bottomBar: { alignItems: "center", paddingBottom: 44 },
  hint: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12 },
  hintText: { color: "#fff", fontSize: 12, fontFamily: FONT.medium },
  errorBanner: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14, maxWidth: "94%" },
  errorText: { flex: 1, fontSize: 12, fontFamily: FONT.medium, lineHeight: 17 },
  messageWrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 18 },
  messageCard: { width: "100%", maxWidth: 380, borderRadius: 18, borderWidth: 1, padding: 24, alignItems: "center", gap: 12 },
  msgIcon: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center" },
  msgTitle: { fontSize: 19, fontFamily: FONT.bold, textAlign: "center" },
  msgDetail: { fontSize: 14, fontFamily: FONT.regular, lineHeight: 20, textAlign: "center" },
  actionCol: { width: "100%", gap: 12, marginTop: 6, alignItems: "center" },
  primaryBtn: { width: "100%", paddingVertical: 14, borderRadius: 12, alignItems: "center" },
  primaryBtnText: { fontSize: 15, fontFamily: FONT.semibold },
  secondaryBtnText: { fontSize: 14, fontFamily: FONT.medium },
  msgCancel: { fontSize: 14, fontFamily: FONT.medium, padding: 8 },
});
