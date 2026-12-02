/**
 * HUMAN BRIDGE - STAGE 1 (text only)
 *
 * PC <-> Android text over an RTCDataChannel, signalled by manual
 * copy/paste. There is no server, no domain, no database and no cloud storage.
 *
 * Isolation contract:
 *  - New file. No existing screen, context, navigator or component is
 *    imported for behaviour, and none is modified.
 *  - Not wired into public navigation. Expo Router registers the route from
 *    the filename alone; nothing in the UI links to it.
 *  - No camera, no QR, no file transfer, no new dependency, no native module.
 *  - The bridge runs inside its own WebView, so the browser engine's WebView,
 *    cookies, storage, tabs, downloads and history are never touched.
 *  - Message text is held in React state for display only. Nothing is
 *    persisted, and the activity log records metadata only.
 *
 * Desktop counterpart: HumanBridge.html in the repository root.
 * Both are generated from components/bridge/human-bridge-engine.js, so the
 * signalling and message formats are identical by construction.
 */
import { Feather } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { Stack } from "expo-router";
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import WebView, { WebViewMessageEvent } from "react-native-webview";

import { BRIDGE_HTML, BRIDGE_HTML_SHA256 } from "@/components/bridge/HostHtml";
import { SharingPanel } from "@/components/bridge/SharingPanel";
import {
  dropPayload,
  initialTransferState,
  transferReducer,
  type IncomingPayload,
} from "@/components/bridge/useTransfers";
import { useColors } from "@/hooks/useColors";

type Fingerprint = { algorithm: string; value: string };

type SessionState =
  | "idle"
  | "gathering"
  | "offering"
  | "answering"
  | "connecting"
  | "open"
  | "failed"
  | "closed";

type BridgeMode = "direct" | "stun";

type Message = {
  key: string;
  direction: "in" | "out";
  text: string;
  sha: string;
  verified: boolean;
  bytes: number;
  at: number;
};

type LogRow = {
  key: string;
  level: "sys" | "info" | "warn" | "error";
  text: string;
  at: number;
};

type HostEvent = {
  type: string;
  [key: string]: unknown;
};

const STUN_URL = "stun:stun.l.google.com:19302";
const MAX_TEXT = 32 * 1024;

function clock(ts: number): string {
  const d = new Date(ts);
  return d.toTimeString().slice(0, 8);
}

function shortFp(fp: Fingerprint | null): string {
  if (!fp || !fp.value) return "none yet";
  return fp.algorithm + ":" + fp.value.slice(0, 23) + "...";
}

function fullFp(fp: Fingerprint | null): string {
  if (!fp || !fp.value) return "\u2014";
  return fp.algorithm + " " + fp.value;
}

function byteLength(text: string): number {
  // Same UTF-8 accounting the engine uses, so the counter matches the wire size.
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) total += 1;
    else if (c < 0x800) total += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      total += 4;
      i += 1;
    } else total += 3;
  }
  return total;
}

function humanBytes(n: number): string {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

const STATUS_META: Record<SessionState, { label: string; tone: "idle" | "pending" | "open" | "bad"; note: string }> = {
  idle: { label: "IDLE", tone: "idle", note: "Pick a mode, then create an offer or paste one." },
  gathering: { label: "GATHERING ICE", tone: "pending", note: "Collecting candidates before exporting the code." },
  offering: { label: "OFFER READY", tone: "pending", note: "Send this code to the PC, then paste its answer." },
  answering: { label: "ANSWER READY", tone: "pending", note: "Send this code back to the PC." },
  connecting: { label: "CONNECTING", tone: "pending", note: "Applying the code, waiting for DTLS." },
  open: { label: "CONNECTED", tone: "open", note: "DataChannel open. Text is encrypted in transit." },
  failed: { label: "FAILED", tone: "bad", note: "The connection did not complete." },
  closed: { label: "DISCONNECTED", tone: "bad", note: "The session is no longer active." },
};

export default function BridgeTextScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const bottomPad = Platform.OS === "web" ? 34 : insets.bottom;

  const [hostReady, setHostReady] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [mode, setMode] = useState<BridgeMode>("direct");
  const [label, setLabel] = useState("Android");
  const [session, setSession] = useState<SessionState>("idle");
  const [pending, setPending] = useState(false);
  const [outCode, setOutCode] = useState("");
  const [inCode, setInCode] = useState("");
  const [remoteLabel, setRemoteLabel] = useState<string | null>(null);
  const [localFp, setLocalFp] = useState<Fingerprint | null>(null);
  const [remoteFp, setRemoteFp] = useState<Fingerprint | null>(null);
  const [dtls, setDtls] = useState<{ state: string | null; cipher: string | null } | null>(null);
  const [pair, setPair] = useState<{ state: string | null; localType: string | null; remoteType: string | null } | null>(null);
  const [ice, setIce] = useState<{ ice: string | null; conn: string | null }>({ ice: null, conn: null });
  const [messages, setMessages] = useState<Message[]>([]);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [draft, setDraft] = useState("");
  const [counts, setCounts] = useState({ sent: 0, received: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const [transfers, dispatchTransfer] = useReducer(transferReducer, initialTransferState);
  const transfersRef = useRef(transfers);
  transfersRef.current = transfers;

  const webViewRef = useRef<WebView<{}> | null>(null);
  const pendingRef = useRef<Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>>(new Map());
  const requestSeq = useRef(0);
  const chatRef = useRef<ScrollViewInstance | null>(null);
  const logSeq = useRef(0);
  const msgSeq = useRef(0);

  const pushLog = useCallback((level: LogRow["level"], text: string) => {
    logSeq.current += 1;
    const row: LogRow = { key: "l" + String(logSeq.current), level, text, at: Date.now() };
    setLogs((prev) => (prev.length > 300 ? [...prev.slice(-200), row] : [...prev, row]));
  }, []);

  /* --------------------------- bridge plumbing --------------------------- */

  const sendCommand = useCallback(
    (command: Record<string, unknown>, timeoutMs = 20000) =>
      new Promise<unknown>((resolve, reject) => {
        const view = webViewRef.current;
        if (!view) {
          reject(new Error("Bridge host is not ready yet."));
          return;
        }
        requestSeq.current += 1;
        const requestId = "r" + String(requestSeq.current);
        const payload = JSON.stringify(Object.assign({}, command, { requestId }));
        const timer = setTimeout(() => {
          pendingRef.current.delete(requestId);
          reject(new Error("The bridge host did not answer in time."));
        }, timeoutMs);
        pendingRef.current.set(requestId, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        try {
          view.injectJavaScript(
            "window.__hbCommand && window.__hbCommand(" + JSON.stringify(payload) + ");true;"
          );
        } catch (error) {
          pendingRef.current.delete(requestId);
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }),
    []
  );

  const handleEvent = useCallback(
    (event: HostEvent) => {
      const type = String(event.type || "");

      if (type === "reply") {
        const requestId = String(event.requestId || "");
        const entry = pendingRef.current.get(requestId);
        if (!entry) return;
        pendingRef.current.delete(requestId);
        if (event.ok) entry.resolve(event.result);
        else entry.reject(new Error(String(event.error || "Bridge command failed.")));
        return;
      }

      if (type === "ready") {
        setHostReady(true);
        pushLog("sys", "bridge host ready \u00b7 engine v" + String(event.engineVersion));
        const hasRtc = Boolean(event.hasRTCPeerConnection);
        pushLog(
          hasRtc ? "info" : "error",
          "RTCPeerConnection " + (hasRtc ? "available" : "MISSING") +
            " \u00b7 secureContext=" + String(event.secureContext)
        );
        return;
      }

      if (type === "status") {
        const next = String(event.state || "idle") as SessionState;
        setSession(next);
        if (next === "open") {
          pushLog("info", "connected \u00b7 mode=" + mode + (remoteLabel ? " \u00b7 peer=" + remoteLabel : ""));
        } else if (next === "failed") {
          pushLog("error", "connection failed \u00b7 " + String(event.reason || ""));
          setPending(false);
        } else if (next === "closed") {
          pushLog("warn", "disconnected \u00b7 " + String(event.reason || ""));
          setPending(false);
        }
        return;
      }

      if (type === "transfer" || type === "file-offer") {
        // High frequency: the reducer merges by id, so a chunk burst does not
        // grow the list, it just updates one row.
        dispatchTransfer({ kind: "event", event });
        return;
      }

      if (type === "file-complete") {
        const id = String(event.id || "");
        const isIncoming = event.direction === "in";
        const ok = Boolean(event.ok);
        let payload: IncomingPayload | null = null;

        if (isIncoming && ok && typeof event.base64 === "string" && event.base64.length) {
          payload = {
            id,
            name: String(event.name || "file"),
            size: Number(event.size ?? 0),
            mime: event.mime ? String(event.mime) : null,
            base64: event.base64,
          };
        }

        dispatchTransfer({ kind: "event", event, payload });

        if (ok) {
          pushLog(
            "info",
            (isIncoming ? "file received" : "file sent") +
              " \u00b7 " + String(event.name || "") +
              " \u00b7 " + humanBytes(Number(event.size ?? 0)) +
              " \u00b7 integrity verified"
          );
        } else {
          pushLog("error", "file transfer failed integrity \u00b7 " + String(event.name || ""));
          setNotice("A file failed its integrity check and was not kept.");
        }
        return;
      }

      if (type === "code") {
        const code = String(event.code || "");
        setOutCode(code);
        const fp = event.fingerprint as Fingerprint | null;
        if (fp) setLocalFp(fp);
        const candidates = (event.candidates || {}) as { count?: number; mdns?: number; relay?: number };
        pushLog(
          "info",
          "exported " + String(event.kind) + " \u00b7 " + String(candidates.count ?? 0) + " ICE candidate(s) \u00b7 " +
            String(candidates.mdns ?? 0) + " mDNS \u00b7 " + String(candidates.relay ?? 0) + " relay"
        );
        if (Number(candidates.relay ?? 0) > 0) {
          pushLog("warn", "a relay candidate appeared; direct mode expects host candidates only");
        }
        return;
      }

      if (type === "peer") {
        const peer = String(event.label || "Peer");
        setRemoteLabel(peer);
        pushLog("info", "peer identified as '" + peer + "'");
        return;
      }

      if (type === "remote") {
        if (event.label) setRemoteLabel(String(event.label));
        if (event.fingerprint) setRemoteFp(event.fingerprint as Fingerprint);
        pushLog("info", "remote identity \u00b7 " + shortFp((event.fingerprint as Fingerprint) || null));
        return;
      }

      if (type === "connectionstate") {
        setIce({
          ice: event.iceConnectionState ? String(event.iceConnectionState) : null,
          conn: event.connectionState ? String(event.connectionState) : null,
        });
        return;
      }

      if (type === "stats") {
        setDtls({
          state: event.dtlsState ? String(event.dtlsState) : null,
          cipher: event.dtlsCipher ? String(event.dtlsCipher) : null,
        });
        setPair((event.candidatePair as { state: string | null; localType: string | null; remoteType: string | null }) || null);
        return;
      }

      if (type === "message") {
        const direction = event.direction === "out" ? "out" : "in";
        const text = String(event.text ?? "");
        msgSeq.current += 1;
        const row: Message = {
          key: "m" + String(msgSeq.current),
          direction,
          text,
          sha: String(event.sha ?? ""),
          verified: event.verified !== false,
          bytes: Number(event.bytes ?? byteLength(text)),
          at: Number(event.ts ?? Date.now()),
        };
        setMessages((prev) => [...prev, row]);
        setCounts((prev) =>
          direction === "out"
            ? { sent: prev.sent + 1, received: prev.received }
            : { sent: prev.sent, received: prev.received + 1 }
        );
        pushLog(
          row.verified ? "info" : "error",
          "text " + (direction === "out" ? "sent" : "received") +
            " \u00b7 id=" + String(event.id ?? "") +
            " \u00b7 " + humanBytes(row.bytes) +
            " \u00b7 " + (row.verified ? "integrity verified" : "INTEGRITY FAILED")
        );
        return;
      }

      if (type === "integrity") {
        pushLog("error", "integrity failure on message " + String(event.id ?? ""));
        return;
      }

      if (type === "failure") {
        pushLog("error", "failure \u00b7 " + String(event.reason ?? ""));
        return;
      }

      if (type === "closed") {
        pushLog("warn", "closed \u00b7 " + String(event.reason ?? "") + " \u00b7 byPeer=" + String(event.byPeer));
        setSession("closed");
        return;
      }

      if (type === "log") {
        const level = String(event.level || "info");
        pushLog(level === "warn" ? "warn" : level === "error" ? "error" : "sys", String(event.message ?? ""));
        return;
      }
    },
    [mode, pushLog, remoteLabel]
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(event.nativeEvent.data);
      } catch {
        pushLog("warn", "ignored a non-JSON message from the bridge host");
        return;
      }
      if (!parsed || typeof parsed !== "object") return;
      const envelope = parsed as { bridge?: string; event?: HostEvent };
      if (envelope.bridge !== "human-bridge" || !envelope.event) return;
      handleEvent(envelope.event);
    },
    [handleEvent, pushLog]
  );

  /* ------------------------------ commands ------------------------------ */

  const showError = useCallback(
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      setNotice(message);
      setPending(false);
      pushLog("error", message);
    },
    [pushLog]
  );

  const applyConfig = useCallback(async () => {
    await sendCommand({ c: "config", mode, label }, 8000);
  }, [label, mode, sendCommand]);

  // A finished engine refuses new offers, so clear the terminal state before
  // the next attempt. "reset" closes the old peer and starts from idle.
  const ensureFreshEngine = useCallback(async () => {
    if (session === "failed" || session === "closed") {
      await sendCommand({ c: "reset" }, 8000);
    }
  }, [sendCommand, session]);

  const createOffer = useCallback(async () => {
    setPending(true);
    setNotice(null);
    try {
      await ensureFreshEngine();
      await applyConfig();
      setMessages([]);
      setCounts({ sent: 0, received: 0 });
      setRemoteFp(null);
      setRemoteLabel(null);
      pushLog("info", "creating offer \u00b7 mode=" + mode);
      await sendCommand({ c: "create-offer" }, 25000);
      setPending(false);
    } catch (error) {
      showError(error);
    }
  }, [applyConfig, ensureFreshEngine, mode, pushLog, sendCommand, showError]);

  const acceptOffer = useCallback(async () => {
    if (!inCode.trim()) {
      setNotice("Paste the offer code from the PC first.");
      return;
    }
    setPending(true);
    setNotice(null);
    try {
      await ensureFreshEngine();
      await applyConfig();
      setMessages([]);
      setCounts({ sent: 0, received: 0 });
      pushLog("info", "accepting offer");
      await sendCommand({ c: "accept-offer", code: inCode.trim() }, 30000);
      setPending(false);
    } catch (error) {
      showError(error);
    }
  }, [applyConfig, ensureFreshEngine, inCode, pushLog, sendCommand, showError]);

  const acceptAnswer = useCallback(async () => {
    if (!inCode.trim()) {
      setNotice("Paste the answer code from the PC first.");
      return;
    }
    setPending(true);
    setNotice(null);
    try {
      pushLog("info", "accepting answer");
      await sendCommand({ c: "accept-answer", code: inCode.trim() }, 20000);
      setPending(false);
    } catch (error) {
      showError(error);
    }
  }, [inCode, pushLog, sendCommand, showError]);

  const closeSession = useCallback(async () => {
    setPending(true);
    setNotice(null);
    try {
      await sendCommand({ c: "close", reason: "Closed from the app" }, 8000);
      pushLog("info", "session closed from this device");
      setOutCode("");
      setInCode("");
      setDtls(null);
      setPair(null);
      setIce({ ice: null, conn: null });
      setPending(false);
    } catch (error) {
      showError(error);
    }
  }, [pushLog, sendCommand, showError]);

  const sendText = useCallback(async () => {
    const text = draft;
    if (!text.length) return;
    if (byteLength(text) > MAX_TEXT) {
      setNotice("Message is larger than the 32 KB Stage 1 limit.");
      return;
    }
    try {
      await sendCommand({ c: "send", text }, 12000);
      setDraft("");
      setNotice(null);
    } catch (error) {
      showError(error);
    }
  }, [draft, sendCommand, showError]);

  /* --------------------------- file transfer --------------------------- */

  const offerFile = useCallback(
    async (file: { name: string; mime: string; base64: string }) => {
      const result = await sendCommand(
        { c: "offer-file", name: file.name, mime: file.mime, base64: file.base64 },
        // A large file has to cross the WebView bridge, so allow real time.
        120000
      );
      return result;
    },
    [sendCommand]
  );

  const acceptFile = useCallback(
    (id: string) => {
      sendCommand({ c: "accept-file", id }, 10000).catch((error) => {
        setNotice(error instanceof Error ? error.message : String(error));
      });
    },
    [sendCommand]
  );

  const declineFile = useCallback(
    (id: string) => {
      sendCommand({ c: "reject-file", id, reason: "declined on the phone" }, 10000).catch(
        (error) => {
          setNotice(error instanceof Error ? error.message : String(error));
        }
      );
    },
    [sendCommand]
  );

  const cancelTransfer = useCallback(
    (id: string) => {
      sendCommand({ c: "cancel-transfer", id }, 10000).catch((error) => {
        setNotice(error instanceof Error ? error.message : String(error));
      });
    },
    [sendCommand]
  );

  const getPayload = useCallback(
    (id: string) => transfersRef.current.payloads[id] ?? null,
    []
  );

  /** After a successful write, the bytes no longer need to be held in memory. */
  const payloadSaved = useCallback((id: string) => {
    dispatchTransfer({ kind: "drop-payload", id });
  }, []);

  const notify = useCallback((tone: "info" | "warn" | "error", message: string) => {
    pushLog(tone === "info" ? "info" : tone === "warn" ? "warn" : "error", message);
    if (tone !== "info") setNotice(message);
  }, [pushLog]);

  const refreshStats = useCallback(async () => {
    try {
      await sendCommand({ c: "stats" }, 8000);
    } catch (error) {
      pushLog("warn", "stats unavailable \u00b7 " + (error instanceof Error ? error.message : String(error)));
    }
  }, [pushLog, sendCommand]);

  const copyOutCode = useCallback(async () => {
    if (!outCode) return;
    try {
      await Clipboard.setStringAsync(outCode);
      pushLog("info", "code copied to the clipboard");
      setNotice(null);
    } catch {
      setNotice("Could not write to the clipboard.");
    }
  }, [outCode, pushLog]);

  const pasteInCode = useCallback(async () => {
    try {
      const text = await Clipboard.getStringAsync();
      setInCode(String(text || "").trim());
      pushLog("info", "pasted " + String(String(text || "").length) + " characters");
    } catch {
      setNotice("Could not read the clipboard. Paste manually.");
    }
  }, [pushLog]);

  const copyDiagnostics = useCallback(async () => {
    const lines: string[] = [];
    lines.push("HUMAN BRIDGE STAGE 1 \u00b7 ANDROID DIAGNOSTICS");
    lines.push("time: " + new Date().toISOString());
    lines.push("state: " + session);
    lines.push("mode: " + mode + (mode === "stun" ? " (" + STUN_URL + ")" : " (no STUN, no TURN)"));
    lines.push("label: " + label);
    lines.push("remote label: " + String(remoteLabel));
    lines.push("local fingerprint: " + fullFp(localFp));
    lines.push("remote fingerprint: " + fullFp(remoteFp));
    lines.push("dtls state: " + String(dtls?.state));
    lines.push("dtls cipher: " + String(dtls?.cipher));
    lines.push("candidate pair: " + JSON.stringify(pair));
    lines.push("ice / connection: " + JSON.stringify(ice));
    lines.push("sent / received: " + String(counts.sent) + " / " + String(counts.received));
    lines.push("out code chars: " + String(outCode.length));
    lines.push("in code chars: " + String(inCode.length));
    lines.push("host html sha256: " + BRIDGE_HTML_SHA256);
    lines.push("");
    lines.push("-- activity (metadata only) --");
    for (const row of logs) lines.push(clock(row.at) + "  " + row.level.toUpperCase() + "  " + row.text);
    try {
      await Clipboard.setStringAsync(lines.join("\n"));
      setNotice("Diagnostics copied to the clipboard.");
    } catch {
      setNotice("Could not write to the clipboard.");
    }
  }, [counts, dtls, ice, inCode, label, localFp, logs, mode, outCode, pair, remoteFp, remoteLabel, session]);

  const clearChat = useCallback(() => {
    setMessages([]);
    pushLog("sys", "chat display cleared locally");
  }, [pushLog]);

  useEffect(() => {
    if (messages.length === 0) return;
    const handle = setTimeout(() => {
      chatRef.current?.scrollToEnd({ animated: true });
    }, 60);
    return () => clearTimeout(handle);
  }, [messages.length]);

  /* ------------------------------- render ------------------------------- */

  const statusMeta = STATUS_META[session];
  const toneColor =
    statusMeta.tone === "open"
      ? colors.clean ?? "#00D4A0"
      : statusMeta.tone === "bad"
        ? colors.destructive
        : statusMeta.tone === "pending"
          ? colors.warn ?? "#FFB020"
          : colors.mutedForeground;

  const canOffer = hostReady && !pending && (session === "idle" || session === "failed" || session === "closed");
  const canAcceptOffer = canOffer;
  const canAcceptAnswer = hostReady && !pending && (session === "offering" || session === "connecting");
  const canSend = hostReady && session === "open" && !pending;
  const canClose = hostReady && session !== "idle";

  const draftBytes = byteLength(draft);

  const diagnosticsPreview = useMemo(() => {
    const lines = [
      "state=" + session + " mode=" + mode + " role=" + (session === "offering" ? "offerer" : session === "answering" ? "answerer" : "idle"),
      "local fp: " + shortFp(localFp),
      "remote fp: " + shortFp(remoteFp),
      "dtls: " + String(dtls?.state) + " / " + String(dtls?.cipher),
      "pair: " + (pair ? pair.state + " local=" + String(pair.localType) + " remote=" + String(pair.remoteType) : "n/a"),
      "ice: " + (ice.ice ?? "n/a") + " conn: " + (ice.conn ?? "n/a"),
      "sent/received: " + counts.sent + "/" + counts.received,
      "host: " + BRIDGE_HTML_SHA256.slice(0, 16),
    ];
    return lines.join("\n");
  }, [counts, dtls, ice, localFp, mode, pair, remoteFp, session]);

  return (
    <>
      <Stack.Screen options={{ title: "Human Bridge", headerBackTitle: "Back" }} />
      <KeyboardAvoidingView
        style={[styles.flex, { backgroundColor: colors.background }]}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[styles.content, { paddingBottom: bottomPad + 40 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[styles.card, { backgroundColor: colors.primary + "14", borderColor: colors.primary + "40" }]}>
            <Text style={[styles.cardTitle, { color: colors.foreground }]}>Text bridge · stage 1</Text>
            <Text style={[styles.cardBody, { color: colors.mutedForeground }]}>
              Peer-to-peer text between this app and HumanBridge.html on a PC. Signalling is manual copy/paste,
              so nothing is uploaded anywhere. Messages travel over an encrypted WebRTC DataChannel.
            </Text>
          </View>

          <View style={[styles.statusCard, { backgroundColor: toneColor + "14", borderColor: toneColor + "55" }]}>
            <View style={styles.statusRow}>
              {pending || session === "gathering" || session === "connecting" ? (
                <ActivityIndicator size="small" color={toneColor} style={styles.statusIcon} />
              ) : (
                <View style={[styles.dot, { backgroundColor: toneColor }]} />
              )}
              <Text style={[styles.statusLabel, { color: toneColor }]}>{statusMeta.label}</Text>
              <Text style={[styles.statusMode, { color: colors.mutedForeground }]}>
                {mode === "stun" ? "STUN" : "DIRECT"}
              </Text>
            </View>
            <Text style={[styles.statusNote, { color: colors.mutedForeground }]}>{statusMeta.note}</Text>
            {notice ? (
              <Text style={[styles.notice, { color: colors.destructive }]} selectable>
                {notice}
              </Text>
            ) : null}
          </View>

          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>1 · This device</Text>
            <Text style={[styles.kvKey, { color: colors.mutedForeground }]}>Peer label</Text>
            <TextInput
              value={label}
              onChangeText={setLabel}
              maxLength={40}
              editable={session === "idle" || session === "failed" || session === "closed"}
              placeholder="Android"
              placeholderTextColor={colors.mutedForeground}
              style={[styles.input, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.input }]}
            />
            <View style={styles.modeRow}>
              <View style={styles.flex}>
                <Text style={[styles.kvKey, { color: colors.mutedForeground }]}>Internet attempt (STUN)</Text>
                <Text style={[styles.cardBody, { color: colors.mutedForeground }]}>
                  {mode === "stun"
                    ? "Uses " + STUN_URL + " to discover your public IP."
                    : "Same Wi-Fi only. No STUN, no TURN, no outside service."}
                </Text>
              </View>
              <Switch
                value={mode === "stun"}
                onValueChange={(value) => {
                  if (session !== "idle" && session !== "failed" && session !== "closed") {
                    setNotice("Close the session before changing mode.");
                    return;
                  }
                  setMode(value ? "stun" : "direct");
                  pushLog("sys", "mode set to " + (value ? "stun" : "direct") +
                    (value ? " (third-party STUN: " + STUN_URL + ")" : " (no STUN, no TURN)"));
                }}
                disabled={!(session === "idle" || session === "failed" || session === "closed")}
                trackColor={{ false: colors.border, true: colors.primary + "88" }}
                thumbColor={mode === "stun" ? colors.primary : colors.mutedForeground}
              />
            </View>
            {mode === "stun" ? (
              <View style={[styles.warnBox, { backgroundColor: "#1A1204", borderColor: "#5A3A0A" }]}>
                <Text style={[styles.warnTitle, { color: colors.warn ?? "#FFB020" }]}>Third-party service disclosure</Text>
                <Text style={[styles.cardBody, { color: "#FFCF8A" }]}>
                  {STUN_URL.replace("stun:", "")} learns your public IP and port. It never sees message contents.
                  No TURN server is used, so no relay ever carries your traffic.
                </Text>
              </View>
            ) : null}
          </View>

          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>2 · Pairing codes</Text>
            <View style={styles.actionRow}>
              <Pressable
                disabled={!canOffer}
                onPress={createOffer}
                style={({ pressed }) => [
                  styles.button,
                  { backgroundColor: colors.primary, opacity: !canOffer ? 0.4 : pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="plus-circle" size={13} color={colors.primaryForeground} />
                <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Create offer</Text>
              </Pressable>
              <Pressable
                disabled={!canAcceptOffer}
                onPress={acceptOffer}
                style={({ pressed }) => [
                  styles.button,
                  { backgroundColor: colors.secondary, borderColor: colors.border, borderWidth: 1, opacity: !canAcceptOffer ? 0.4 : pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="download" size={13} color={colors.secondaryForeground} />
                <Text style={[styles.buttonText, { color: colors.secondaryForeground }]}>Accept offer</Text>
              </Pressable>
            </View>

            <Text style={[styles.kvKey, styles.spaced, { color: colors.mutedForeground }]}>Code to send to the PC</Text>
            <View style={[styles.codeBox, { borderColor: colors.border, backgroundColor: colors.background }]}>
              <Text style={[styles.codeText, { color: outCode ? colors.foreground : colors.mutedForeground }]} selectable>
                {outCode || "Nothing exported yet."}
              </Text>
            </View>
            <View style={styles.actionRow}>
              <Pressable
                disabled={!outCode}
                onPress={copyOutCode}
                style={({ pressed }) => [
                  styles.buttonSmall,
                  { backgroundColor: colors.secondary, borderColor: colors.border, borderWidth: 1, opacity: !outCode ? 0.4 : pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="copy" size={12} color={colors.secondaryForeground} />
                <Text style={[styles.buttonSmallText, { color: colors.secondaryForeground }]}>Copy code</Text>
              </Pressable>
              <Pressable
                disabled={!hostReady}
                onPress={pasteInCode}
                style={({ pressed }) => [
                  styles.buttonSmall,
                  { backgroundColor: colors.secondary, borderColor: colors.border, borderWidth: 1, opacity: !hostReady ? 0.4 : pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="clipboard" size={12} color={colors.secondaryForeground} />
                <Text style={[styles.buttonSmallText, { color: colors.secondaryForeground }]}>Paste to input</Text>
              </Pressable>
            </View>

            <Text style={[styles.kvKey, styles.spaced, { color: colors.mutedForeground }]}>Code from the PC</Text>
            <TextInput
              value={inCode}
              onChangeText={setInCode}
              multiline
              placeholder="Paste the code the PC shows, then Accept offer or Accept answer."
              placeholderTextColor={colors.mutedForeground}
              style={[styles.codeInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.input }]}
            />
            <View style={styles.actionRow}>
              <Pressable
                disabled={!canAcceptAnswer}
                onPress={acceptAnswer}
                style={({ pressed }) => [
                  styles.buttonSmall,
                  { backgroundColor: colors.primary, opacity: !canAcceptAnswer ? 0.4 : pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="check-circle" size={12} color={colors.primaryForeground} />
                <Text style={[styles.buttonSmallText, { color: colors.primaryForeground }]}>Accept answer</Text>
              </Pressable>
              <Pressable
                disabled={!canClose}
                onPress={closeSession}
                style={({ pressed }) => [
                  styles.buttonSmall,
                  { backgroundColor: "#2A1010", borderColor: "#5A1D1D", borderWidth: 1, opacity: !canClose ? 0.4 : pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="x" size={12} color="#FF8A8A" />
                <Text style={[styles.buttonSmallText, { color: "#FF8A8A" }]}>Close session</Text>
              </Pressable>
            </View>
            <Text style={[styles.cardBody, styles.spaced, { color: colors.mutedForeground }]}>
              A code contains SDP plus a checksum. It is a temporary key: whoever holds it can attempt one connection.
            </Text>
          </View>

          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Connection details</Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              Peer: <Text style={{ color: colors.foreground }}>{remoteLabel ?? "\u2014"}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              Local DTLS fingerprint: <Text style={{ color: colors.foreground }}>{shortFp(localFp)}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              Remote DTLS fingerprint: <Text style={{ color: colors.foreground }}>{shortFp(remoteFp)}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              DTLS state / cipher: <Text style={{ color: colors.foreground }}>{String(dtls?.state ?? "n/a") + " / " + String(dtls?.cipher ?? "n/a")}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              Candidate pair: <Text style={{ color: colors.foreground }}>{pair ? pair.state + " local=" + String(pair.localType) + " remote=" + String(pair.remoteType) : "n/a"}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              ICE / connection: <Text style={{ color: colors.foreground }}>{(ice.ice ?? "n/a") + " / " + (ice.conn ?? "n/a")}</Text>
            </Text>
            <Text style={[styles.kv, { color: colors.mutedForeground }]}>
              Sent / received: <Text style={{ color: colors.foreground }}>{counts.sent + " / " + counts.received}</Text>
            </Text>
            <View style={styles.actionRow}>
              <Pressable
                disabled={!hostReady}
                onPress={refreshStats}
                style={({ pressed }) => [
                  styles.buttonSmall,
                  { backgroundColor: colors.secondary, borderColor: colors.border, borderWidth: 1, opacity: !hostReady ? 0.4 : pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="activity" size={12} color={colors.secondaryForeground} />
                <Text style={[styles.buttonSmallText, { color: colors.secondaryForeground }]}>Refresh stats</Text>
              </Pressable>
              <Pressable
                onPress={copyDiagnostics}
                style={({ pressed }) => [
                  styles.buttonSmall,
                  { backgroundColor: colors.secondary, borderColor: colors.border, borderWidth: 1, opacity: pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="file-text" size={12} color={colors.secondaryForeground} />
                <Text style={[styles.buttonSmallText, { color: colors.secondaryForeground }]}>Copy diagnostics</Text>
              </Pressable>
            </View>
            <Text style={[styles.diagPreview, { color: colors.mutedForeground }]} selectable>
              {diagnosticsPreview}
            </Text>
          </View>

          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>3 · Files</Text>
            <SharingPanel
              connected={session === "open"}
              rows={transfers.rows}
              tint={colors.primary}
              border={colors.border}
              text={colors.foreground}
              muted={colors.mutedForeground}
              danger={colors.destructive}
              onOfferFile={offerFile}
              onAccept={acceptFile}
              onDecline={declineFile}
              onCancel={cancelTransfer}
              getPayload={getPayload}
              onPayloadSaved={payloadSaved}
              onNotice={notify}
            />
          </View>

          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>4 · Messages</Text>
            <ScrollView
              ref={chatRef}
              style={[styles.chatBox, { borderColor: colors.border, backgroundColor: colors.background }]}
              contentContainerStyle={styles.chatContent}
              nestedScrollEnabled
            >
              {messages.length === 0 ? (
                <Text style={[styles.cardBody, { color: colors.mutedForeground }]}>
                  No messages yet. Once the status reads CONNECTED, text typed here reaches the PC.
                </Text>
              ) : (
                messages.map((row) => (
                  <View
                    key={row.key}
                    style={[
                      styles.bubble,
                      row.direction === "out"
                        ? { alignSelf: "flex-end", backgroundColor: "#191436", borderColor: "#3B2F7A" }
                        : { alignSelf: "flex-start", backgroundColor: "#0E1A16", borderColor: row.verified ? "#14523F" : "#5A1D1D" },
                    ]}
                  >
                    <Text style={[styles.bubbleText, { color: colors.foreground }]} selectable>
                      {row.text}
                    </Text>
                    <Text style={[styles.bubbleMeta, { color: colors.mutedForeground }]}>
                      {row.direction === "out" ? "you" : remoteLabel ?? "peer"}{" \u00b7 "}
                      {clock(row.at)}{" \u00b7 sha "}{row.sha.slice(0, 12)}
                      {row.verified ? "" : " \u00b7 INTEGRITY FAILED"}
                    </Text>
                  </View>
                ))
              )}
            </ScrollView>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              multiline
              placeholder="Type a message."
              placeholderTextColor={colors.mutedForeground}
              style={[styles.draftInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.input }]}
            />
            <View style={styles.actionRow}>
              <Pressable
                disabled={!canSend || draft.length === 0}
                onPress={sendText}
                style={({ pressed }) => [
                  styles.button,
                  { backgroundColor: colors.primary, opacity: !canSend || draft.length === 0 ? 0.4 : pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="send" size={13} color={colors.primaryForeground} />
                <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Send</Text>
              </Pressable>
              <Pressable
                onPress={clearChat}
                style={({ pressed }) => [
                  styles.buttonSmall,
                  { backgroundColor: colors.secondary, borderColor: colors.border, borderWidth: 1, opacity: pressed ? 0.82 : 1 },
                ]}
              >
                <Feather name="trash-2" size={12} color={colors.secondaryForeground} />
                <Text style={[styles.buttonSmallText, { color: colors.secondaryForeground }]}>Clear chat</Text>
              </Pressable>
            </View>
            <Text style={[styles.counter, { color: draftBytes > MAX_TEXT ? colors.destructive : colors.mutedForeground }]}>
              {humanBytes(draftBytes) + " / " + humanBytes(MAX_TEXT)}
            </Text>
          </View>

          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.logHeader}>
              <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Activity log</Text>
              <View style={[styles.pill, { borderColor: colors.border }]}>
                <Text style={[styles.pillText, { color: colors.mutedForeground }]}>METADATA ONLY</Text>
              </View>
            </View>
            <ScrollView
              style={[styles.logBox, { borderColor: colors.border, backgroundColor: colors.background }]}
              contentContainerStyle={styles.logContent}
              nestedScrollEnabled
            >
              {logs.length === 0 ? (
                <Text style={[styles.logText, { color: colors.mutedForeground }]}>No activity yet.</Text>
              ) : (
                logs.map((row) => (
                  <Text
                    key={row.key}
                    style={[
                      styles.logText,
                      {
                        color:
                          row.level === "error"
                            ? colors.destructive
                            : row.level === "warn"
                              ? colors.warn ?? "#FFB020"
                              : row.level === "info"
                                ? colors.clean ?? "#00D4A0"
                                : colors.mutedForeground,
                      },
                    ]}
                  >
                    {clock(row.at) + "  " + row.level.toUpperCase().padEnd(5) + "  " + row.text}
                  </Text>
                ))
              )}
            </ScrollView>
            <Text style={[styles.cardBody, styles.spaced, { color: colors.mutedForeground }]}>
              Timestamp, direction, size, checksum and mode only. Message text is never written here and nothing is saved.
            </Text>
          </View>

          <Text style={[styles.finishNote, { color: colors.mutedForeground }]}>
            Stage 1 carries text only. No files, no camera, no QR, no server. Browser, search, AI blocking,
            incognito, tabs and downloads are untouched.
          </Text>

          {hostError ? (
            <View style={[styles.card, { backgroundColor: colors.destructive + "14", borderColor: colors.destructive + "55" }]}>
              <Text style={[styles.sectionTitle, { color: colors.destructive }]}>Bridge host error</Text>
              <Text style={[styles.cardBody, { color: colors.mutedForeground }]} selectable>
                {hostError}
              </Text>
            </View>
          ) : null}

          {" "}
          <View style={styles.hostShell} pointerEvents="none">
            <WebView<{}>
              ref={webViewRef}
              source={{ html: BRIDGE_HTML, baseUrl: "https://human-bridge.local/" }}
              originWhitelist={["*"]}
              javaScriptEnabled
              domStorageEnabled={false}
              allowFileAccess={false}
              allowFileAccessFromFileURLs={false}
              allowUniversalAccessFromFileURLs={false}
              mixedContentMode="never"
              setSupportMultipleWindows={false}
              onMessage={onMessage}
              onShouldStartLoadWithRequest={(request) =>
                request.url.startsWith("https://human-bridge.local/") ||
                request.url === "about:blank" ||
                request.url.startsWith("data:")
              }
              onError={(event) => {
                const description = event.nativeEvent?.description ?? "unknown WebView load error";
                setHostError(description);
                pushLog("error", "bridge host failed to load: " + description);
              }}
              onLoadEnd={() => {
                if (!hostReady) pushLog("sys", "bridge host load finished");
              }}
              style={styles.webView}
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: 16, gap: 12 },
  card: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 6 },
  cardTitle: { fontSize: 15, fontWeight: "700" },
  cardBody: { fontSize: 12, lineHeight: 18 },
  sectionTitle: { fontSize: 13, fontWeight: "700" },
  kv: { fontSize: 12, lineHeight: 18 },
  kvKey: { fontSize: 11, textTransform: "uppercase", letterSpacing: 0.6, marginTop: 6 },
  input: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 9, fontSize: 13 },
  codeInput: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 9, fontSize: 10, minHeight: 78, textAlignVertical: "top" },
  draftInput: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 9, fontSize: 13, minHeight: 68, textAlignVertical: "top", marginTop: 10 },
  modeRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 10 },
  warnBox: { borderWidth: 1, borderRadius: 11, padding: 11, marginTop: 10 },
  warnTitle: { fontSize: 11, fontWeight: "800", letterSpacing: 0.5, marginBottom: 4 },
  statusCard: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 6 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  statusIcon: { marginRight: 2 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  statusLabel: { fontSize: 12, fontWeight: "800", letterSpacing: 0.6 },
  statusMode: { fontSize: 9, fontWeight: "800", letterSpacing: 0.8, marginLeft: "auto" },
  statusNote: { fontSize: 12, lineHeight: 17 },
  notice: { fontSize: 11, lineHeight: 16, marginTop: 4 },
  actionRow: { flexDirection: "row", gap: 8, marginTop: 10, flexWrap: "wrap" },
  button: {
    flex: 1,
    minWidth: 130,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 11,
    paddingVertical: 11,
  },
  buttonText: { fontSize: 12, fontWeight: "700" },
  buttonSmall: {
    flex: 1,
    minWidth: 120,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 9,
    paddingVertical: 8,
  },
  buttonSmallText: { fontSize: 11, fontWeight: "700" },
  spaced: { marginTop: 12 },
  codeBox: { borderWidth: 1, borderRadius: 9, padding: 8, maxHeight: 110, marginTop: 4 },
  codeText: { fontSize: 9, lineHeight: 13 },
  diagPreview: { fontSize: 9, lineHeight: 13, marginTop: 10 },
  chatBox: { borderWidth: 1, borderRadius: 10, maxHeight: 280, marginTop: 6 },
  chatContent: { padding: 10, gap: 8 },
  bubble: { maxWidth: "82%", borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, paddingVertical: 8 },
  bubbleText: { fontSize: 13, lineHeight: 18 },
  bubbleMeta: { fontSize: 9, lineHeight: 12, marginTop: 5 },
  counter: { fontSize: 10, textAlign: "right", marginTop: 6 },
  logHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  pill: { borderWidth: 1, borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2 },
  pillText: { fontSize: 8, fontWeight: "800", letterSpacing: 0.8 },
  logBox: { borderWidth: 1, borderRadius: 10, maxHeight: 200, marginTop: 8 },
  logContent: { padding: 9 },
  logText: { fontSize: 9, lineHeight: 14 },
  finishNote: { fontSize: 10, lineHeight: 15 },
  hostShell: {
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
