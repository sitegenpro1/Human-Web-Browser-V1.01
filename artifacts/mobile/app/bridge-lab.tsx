/**
 * HUMAN BRIDGE - STAGE 0 PROBE (isolated feasibility gate)
 *
 * Purpose: prove that the WebView already shipped inside this app (via the
 * installed react-native-webview dependency) can open an RTCDataChannel
 * between two local RTCPeerConnection instances and carry a DTLS-encrypted
 * message.
 *
 * Isolation contract:
 *  - New file only. No existing screen, context, navigator or component is
 *    imported for behaviour, and none is modified.
 *  - Not wired into public navigation. Expo Router registers the route from
 *    the filename alone; there is no link to it anywhere in the UI.
 *  - No camera, no QR, no native WebRTC module, no new dependency, no backend,
 *    no cloud, no TURN, no STUN. Two peers live inside one WebView.
 *  - Nothing is persisted. No history, tabs, cookies, downloads or private-mode
 *    state is read or written.
 *
 * Desktop half of the proof: open components/bridge/WebRtcProbe.html directly
 * in Chrome/Edge/Firefox. It runs the identical probe engine.
 */
import { Feather } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { Stack } from "expo-router";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import WebView, { WebViewMessageEvent } from "react-native-webview";

import { PROBE_HTML, PROBE_HTML_SHA256 } from "@/components/bridge/WebRtcProbeHtml";
import { useColors } from "@/hooks/useColors";

type StepStatus = "PASS" | "FAIL" | "INFO";

type ProbeStep = {
  id: string;
  title: string;
  status: StepStatus;
  detail: string;
  at: number;
};

type ProbeResult = {
  ok: boolean;
  verdict: "PASS" | "FAIL";
  failedSteps: string[];
  steps: ProbeStep[];
  receivedText: string | null;
  receivedBinaryBytes: number | null;
  diagnostics: {
    constructorType: string | null;
    iceServersConfigured: number;
    channelLabel: string | null;
    sdpOfferBytes: number | null;
    sdpAnswerBytes: number | null;
    fingerprints: { peerA: { algorithm: string; value: string } | null; peerB: { algorithm: string; value: string } | null };
    dtls: { state: string | null; cipher: string | null };
    candidatePair: { state: string | null; localType: string | null; remoteType: string | null };
    secureContext: boolean | null;
    errors: string[];
    warnings: string[];
  };
  durationMs: number;
  completed: boolean;
};

type EnvInfo = {
  ua: string;
  ready: boolean;
  secureContext: boolean | null;
  hasRTCPeerConnection: boolean;
  origin: string;
};

type Phase = "boot" | "running" | "done" | "fatal";

const STATUS_COLOR: Record<StepStatus, string> = {
  PASS: "#00D4A0",
  FAIL: "#FF5A5A",
  INFO: "#7F9CFF",
};

function shortenFingerprint(fp: { algorithm: string; value: string } | null): string {
  if (!fp || !fp.value) return "none";
  const head = fp.value.slice(0, 23);
  return fp.algorithm + ":" + head + "...";
}

export default function BridgeLabScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const bottomPad = Platform.OS === "web" ? 34 : insets.bottom;

  const [phase, setPhase] = useState<Phase>("boot");
  const [steps, setSteps] = useState<ProbeStep[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [webViewError, setWebViewError] = useState<string | null>(null);
  const [runId, setRunId] = useState(0);
  const [copied, setCopied] = useState(false);

  // react-native-webview 14 declares `class WebView<P = undefined>`, which
  // collapses default props to `never`. Supplying `{}` restores real prop
  // typing, exactly as BrowserView.native.tsx already does.
  const webViewRef = useRef<WebView<{}> | null>(null);

  const pushStep = useCallback((step: ProbeStep) => {
    setSteps((prev) => {
      const next = prev.filter((s) => s.id !== step.id);
      next.push(step);
      return next;
    });
  }, []);

  const pushLog = useCallback((line: string) => {
    setLogs((prev) => {
      const next = prev.length > 220 ? prev.slice(-160) : prev.slice();
      next.push(line);
      return next;
    });
  }, []);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(event.nativeEvent.data);
      } catch {
        pushLog("non-JSON message from probe WebView");
        return;
      }
      if (!parsed || typeof parsed !== "object") return;
      const envelope = parsed as { bridge?: string; payload?: Record<string, unknown> };
      if (envelope.bridge !== "human-bridge-probe" || !envelope.payload) return;
      const payload = envelope.payload;
      const type = String(payload.type ?? "");

      if (type === "ready") {
        setEnv({
          ua: String(payload.ua ?? "unknown"),
          ready: true,
          secureContext: typeof payload.secureContext === "boolean" ? payload.secureContext : null,
          hasRTCPeerConnection: Boolean(payload.hasRTCPeerConnection),
          origin: String(payload.origin ?? "unknown"),
        });
        pushLog(
          "ready: RTCPeerConnection=" + String(Boolean(payload.hasRTCPeerConnection)) +
          " secureContext=" + String(payload.secureContext)
        );
        return;
      }

      if (type === "start") {
        setPhase("running");
        setFatal(null);
        return;
      }

      if (type === "step" && payload.step && typeof payload.step === "object") {
        pushStep(payload.step as ProbeStep);
        return;
      }

      if (type === "log") {
        pushLog(String(payload.message ?? ""));
        return;
      }

      if (type === "result" && payload.result && typeof payload.result === "object") {
        const parsedResult = payload.result as ProbeResult;
        setResult(parsedResult);
        setSteps(parsedResult.steps ?? []);
        setPhase("done");
        pushLog("RESULT " + parsedResult.verdict + " in " + String(parsedResult.durationMs) + "ms");
        return;
      }

      if (type === "fatal") {
        setFatal(String(payload.message ?? "unknown failure"));
        setPhase("fatal");
        return;
      }
    },
    [pushLog, pushStep]
  );

  const restart = useCallback(() => {
    setSteps([]);
    setLogs([]);
    setResult(null);
    setFatal(null);
    setWebViewError(null);
    setEnv(null);
    setCopied(false);
    setPhase("boot");
    setRunId((n) => n + 1);
  }, []);

  const verdict = useMemo(() => {
    if (webViewError) return { kind: "fail" as const, label: "FAIL - WEBVIEW ERROR", note: webViewError };
    if (phase === "fatal") return { kind: "fail" as const, label: "FAIL - PROBE CRASHED", note: fatal ?? "unknown" };
    if (phase === "done" && result) {
      if (result.ok) return { kind: "pass" as const, label: "PASS - WEBRTC DATA CHANNEL PROVEN", note: "DTLS-encrypted, direct, message received" };
      const rtcMissing = (result.failedSteps ?? []).includes("api-rtc");
      return {
        kind: "fail" as const,
        label: rtcMissing ? "FAIL - WEBRTC UNAVAILABLE IN THIS WEBVIEW" : "FAIL - DATA CHANNEL NOT PROVEN",
        note: rtcMissing
          ? "STOP. Do not add a native WebRTC package or custom development build without approval."
          : "Failed steps: " + (result.failedSteps ?? []).join(", "),
      };
    }
    if (phase === "running") return { kind: "run" as const, label: "RUNNING - LOCAL PEER-TO-PEER HANDSHAKE", note: "No network, no STUN, no TURN, no backend" };
    return { kind: "run" as const, label: "STARTING PROBE WEBVIEW", note: "loading isolated probe document" };
  }, [phase, result, fatal, webViewError]);

  const diagnosticsText = useMemo(() => {
    const lines: string[] = [];
    lines.push("HUMAN BRIDGE STAGE 0 PROBE");
    lines.push("verdict: " + verdict.label);
    lines.push("note: " + verdict.note);
    lines.push("html sha256: " + PROBE_HTML_SHA256);
    if (env) {
      lines.push("secureContext: " + String(env.secureContext));
      lines.push("hasRTCPeerConnection: " + String(env.hasRTCPeerConnection));
      lines.push("origin: " + env.origin);
      lines.push("userAgent: " + env.ua);
    }
    if (result) {
      const d = result.diagnostics;
      lines.push("durationMs: " + String(result.durationMs));
      lines.push("constructor: " + String(d.constructorType));
      lines.push("iceServers: " + String(d.iceServersConfigured));
      lines.push("channelLabel: " + String(d.channelLabel));
      lines.push("sdpOfferChars: " + String(d.sdpOfferBytes));
      lines.push("sdpAnswerChars: " + String(d.sdpAnswerBytes));
      lines.push("fingerprintA: " + shortenFingerprint(d.fingerprints?.peerA ?? null));
      lines.push("fingerprintB: " + shortenFingerprint(d.fingerprints?.peerB ?? null));
      lines.push("dtlsState: " + String(d.dtls?.state));
      lines.push("dtlsCipher: " + String(d.dtls?.cipher));
      lines.push("candidatePair: " + JSON.stringify(d.candidatePair));
      lines.push("receivedText: " + String(result.receivedText));
      lines.push("receivedBinaryBytes: " + String(result.receivedBinaryBytes));
    }
    lines.push("");
    lines.push("-- steps --");
    for (const step of steps) {
      lines.push("[" + step.status + "] " + step.id + " :: " + step.title);
      if (step.detail) lines.push("        " + step.detail);
    }
    if (result?.diagnostics?.warnings?.length) {
      lines.push("");
      lines.push("-- warnings --");
      for (const w of result.diagnostics.warnings) lines.push(w);
    }
    if (result?.diagnostics?.errors?.length) {
      lines.push("");
      lines.push("-- errors --");
      for (const e of result.diagnostics.errors) lines.push(e);
    }
    return lines.join("\n");
  }, [env, result, steps, verdict]);

  const copyDiagnostics = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(diagnosticsText);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }, [diagnosticsText]);

  const verdictColor =
    verdict.kind === "pass"
      ? colors.clean ?? "#00D4A0"
      : verdict.kind === "fail"
        ? colors.destructive
        : colors.primary;

  return (
    <>
      <Stack.Screen options={{ title: "Human Bridge - Stage 0 Probe", headerBackTitle: "Back" }} />
      <ScrollView
        style={[styles.flex, { backgroundColor: colors.background }]}
        contentContainerStyle={[styles.content, { paddingBottom: bottomPad + 40 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.card, { backgroundColor: colors.primary + "14", borderColor: colors.primary + "40" }]}>
          <Text style={[styles.cardTitle, { color: colors.foreground }]}>Feasibility gate - isolated probe</Text>
          <Text style={[styles.cardBody, { color: colors.mutedForeground }]}>
            Two RTCPeerConnection instances are created inside the app&apos;s own WebView. Offer, answer and ICE
            candidates are exchanged locally. One DataChannel carries{" "}
            <Text style={{ color: colors.foreground }}>HUMAN_BRIDGE_TEST</Text>. No camera, no QR, no native WebRTC
            module, no new dependency, no backend, no STUN, no TURN.
          </Text>
        </View>

        <View style={[styles.verdictCard, { backgroundColor: verdictColor + "16", borderColor: verdictColor + "66" }]}>
          <View style={styles.verdictHeader}>
            {phase === "running" ? (
              <ActivityIndicator size="small" color={verdictColor} style={{ marginRight: 8 }} />
            ) : (
              <Feather
                name={verdict.kind === "pass" ? "shield" : verdict.kind === "fail" ? "alert-octagon" : "loader"}
                size={16}
                color={verdictColor}
                style={{ marginRight: 8 }}
              />
            )}
            <Text style={[styles.verdictLabel, { color: verdictColor }]}>{verdict.label}</Text>
          </View>
          <Text style={[styles.verdictNote, { color: colors.mutedForeground }]}>{verdict.note}</Text>
        </View>

        {verdict.kind === "fail" && (result?.failedSteps ?? []).includes("api-rtc") ? (
          <View style={[styles.stopCard, { backgroundColor: colors.destructive + "18", borderColor: colors.destructive + "66" }]}>
            <Text style={[styles.stopTitle, { color: colors.destructive }]}>GATE CLOSED - STOP</Text>
            <Text style={[styles.cardBody, { color: colors.mutedForeground }]}>
              This WebView did not expose RTCPeerConnection. Per the agreed gate, no native WebRTC package and no
              custom development build will be introduced. Escalate for a decision before any further Bridge work.
            </Text>
          </View>
        ) : null}

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Environment</Text>
          <Text style={[styles.kv, { color: colors.mutedForeground }]}>
            RTCPeerConnection:{" "}
            <Text style={{ color: env?.hasRTCPeerConnection ? colors.clean : colors.destructive }}>
              {env ? (env.hasRTCPeerConnection ? "present" : "missing") : "checking"}
            </Text>
          </Text>
          <Text style={[styles.kv, { color: colors.mutedForeground }]}>
            Secure context: <Text style={{ color: colors.foreground }}>{env ? String(env.secureContext) : "checking"}</Text>
          </Text>
          <Text style={[styles.kv, { color: colors.mutedForeground }]}>
            Probe document: <Text style={{ color: colors.foreground }}>{PROBE_HTML_SHA256.slice(0, 16)}</Text>
          </Text>
          <Text style={[styles.ua, { color: colors.mutedForeground }]} selectable>
            {env?.ua ?? "reading userAgent..."}
          </Text>
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Steps</Text>
          {steps.length === 0 ? (
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>Waiting for first probe step...</Text>
          ) : (
            steps.map((step) => (
              <View
                key={step.id}
                style={[styles.stepRow, { borderColor: colors.border, backgroundColor: colors.muted }]}
              >
                <View style={[styles.badge, { backgroundColor: STATUS_COLOR[step.status] + "22", borderColor: STATUS_COLOR[step.status] + "66" }]}>
                  <Text style={[styles.badgeText, { color: STATUS_COLOR[step.status] }]}>{step.status}</Text>
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.stepTitle, { color: colors.foreground }]}>{step.title}</Text>
                  {step.detail ? (
                    <Text style={[styles.stepDetail, { color: colors.mutedForeground }]} selectable>
                      {step.detail}
                    </Text>
                  ) : null}
                </View>
                <Text style={[styles.stepTime, { color: colors.mutedForeground }]}>{step.at}ms</Text>
              </View>
            ))
          )}
        </View>

        {result ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Diagnostics</Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              SDP offer / answer: <Text style={{ color: colors.foreground }}>{String(result.diagnostics.sdpOfferBytes)} / {String(result.diagnostics.sdpAnswerBytes)} chars</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              DTLS fingerprint A: <Text style={{ color: colors.foreground }}>{shortenFingerprint(result.diagnostics.fingerprints.peerA)}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              DTLS fingerprint B: <Text style={{ color: colors.foreground }}>{shortenFingerprint(result.diagnostics.fingerprints.peerB)}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              DTLS state / cipher:{" "}
              <Text style={{ color: colors.foreground }}>
                {String(result.diagnostics.dtls.state)} / {String(result.diagnostics.dtls.cipher)}
              </Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              Candidate pair: <Text style={{ color: colors.foreground }}>{JSON.stringify(result.diagnostics.candidatePair)}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              Received text: <Text style={{ color: colors.foreground }}>{String(result.receivedText)}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              Binary frame bytes: <Text style={{ color: colors.foreground }}>{String(result.receivedBinaryBytes)}</Text>
            </Text>
            {result.diagnostics.warnings.length > 0 ? (
              <View style={styles.blockGap}>
                <Text style={[styles.sectionTitle, { color: colors.warn ?? "#FFB020" }]}>Warnings</Text>
                {result.diagnostics.warnings.map((w, i) => (
                  <Text key={"w" + i} style={[styles.stepDetail, { color: colors.mutedForeground }]} selectable>
                    {w}
                  </Text>
                ))}
              </View>
            ) : null}
            {result.diagnostics.errors.length > 0 ? (
              <View style={styles.blockGap}>
                <Text style={[styles.sectionTitle, { color: colors.destructive }]}>Errors</Text>
                {result.diagnostics.errors.map((e, i) => (
                  <Text key={"e" + i} style={[styles.stepDetail, { color: colors.destructive }]} selectable>
                    {e}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {webViewError ? (
          <View style={[styles.card, { backgroundColor: colors.destructive + "14", borderColor: colors.destructive + "55" }]}>
            <Text style={[styles.sectionTitle, { color: colors.destructive }]}>WebView error</Text>
            <Text style={[styles.stepDetail, { color: colors.mutedForeground }]} selectable>
              {webViewError}
            </Text>
          </View>
        ) : null}

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Probe console</Text>
          <View style={[styles.console, { borderColor: colors.border, backgroundColor: colors.background }]}>
            <Text style={[styles.consoleText, { color: colors.clean ?? "#00D4A0" }]} selectable>
              {logs.length === 0 ? "no probe output yet" : logs.join("\n")}
            </Text>
          </View>
        </View>

        <View style={styles.actions}>
          <Pressable
            onPress={restart}
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: colors.primary, opacity: pressed ? 0.8 : 1 },
            ]}
          >
            <Feather name="refresh-cw" size={14} color={colors.primaryForeground} />
            <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Run probe again</Text>
          </Pressable>

          <Pressable
            onPress={copyDiagnostics}
            style={({ pressed }) => [
              styles.button,
              {
                backgroundColor: colors.secondary,
                borderColor: colors.border,
                borderWidth: 1,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Feather name={copied ? "check" : "clipboard"} size={14} color={colors.secondaryForeground} />
            <Text style={[styles.buttonText, { color: colors.secondaryForeground }]}>
              {copied ? "Diagnostics copied" : "Copy diagnostics"}
            </Text>
          </Pressable>
        </View>

        <Text style={[styles.footnote, { color: colors.mutedForeground }]}>
          Stage 0 only. No Bridge entry exists in public navigation, no pairing, no files, no signalling, no server.
          Browser engine, search, AI blocking, incognito, tabs, downloads and settings are untouched.
        </Text>

        <View style={styles.webViewShell} pointerEvents="none">
          <WebView<{}>
            key={"probe-" + runId}
            ref={webViewRef}
            source={{ html: PROBE_HTML, baseUrl: "https://human-bridge-probe.local/" }}
            originWhitelist={["*"]}
            javaScriptEnabled
            domStorageEnabled={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            mixedContentMode="never"
            setSupportMultipleWindows={false}
            onMessage={handleMessage}
            onError={(event) => {
              const description = event.nativeEvent?.description ?? "unknown WebView load error";
              setWebViewError(description);
              setPhase("fatal");
            }}
            style={styles.webView}
          />
        </View>

        <Text style={[styles.footnote, { color: colors.mutedForeground }]}>
          The probe document runs off-screen. The console above mirrors its output.
        </Text>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: 16, gap: 12 },
  card: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 6 },
  cardTitle: { fontSize: 15, fontWeight: "700" },
  cardBody: { fontSize: 12, lineHeight: 18 },
  sectionTitle: { fontSize: 13, fontWeight: "700", marginBottom: 2 },
  kv: { fontSize: 12, lineHeight: 18 },
  ua: { fontSize: 10, lineHeight: 14, marginTop: 4 },
  verdictCard: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 6 },
  verdictHeader: { flexDirection: "row", alignItems: "center" },
  verdictLabel: { fontSize: 12, fontWeight: "800", letterSpacing: 0.5, flexShrink: 1 },
  verdictNote: { fontSize: 12, lineHeight: 17 },
  stopCard: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 6 },
  stopTitle: { fontSize: 12, fontWeight: "800", letterSpacing: 0.5 },
  stepRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginTop: 6,
  },
  badge: { borderWidth: 1, borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2 },
  badgeText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.5 },
  stepTitle: { fontSize: 12, fontWeight: "600" },
  stepDetail: { fontSize: 11, lineHeight: 16, marginTop: 2 },
  stepTime: { fontSize: 9, marginLeft: 6 },
  blockGap: { marginTop: 8, gap: 2 },
  console: { borderWidth: 1, borderRadius: 8, padding: 8, maxHeight: 180 },
  consoleText: { fontSize: 9, lineHeight: 13 },
  actions: { flexDirection: "row", gap: 8 },
  button: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 12,
    paddingVertical: 11,
  },
  buttonText: { fontSize: 12, fontWeight: "700" },
  footnote: { fontSize: 10, lineHeight: 15 },
  // The probe WebView must be laid out (non-zero size) for Android to load and
  // execute WebRTC, so it is parked off-screen instead of collapsed.
  webViewShell: {
    position: "absolute",
    left: -1000,
    top: -1000,
    width: 1,
    height: 1,
    opacity: 0,
    overflow: "hidden",
  },
  webView: { width: 1, height: 1, opacity: 0 },
});
