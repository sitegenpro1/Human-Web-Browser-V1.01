import { NativeModule, requireNativeModule } from "expo";
import { Platform } from "react-native";

export type PairingState =
  | "idle"
  | "connecting"
  | "tls"
  | "pairing"
  | "awaiting_approval"
  | "connected"
  | "closed"
  | "error";
export type DeviceIdentity = {
  fingerprint: string;
  deviceName: string;
};

export type SessionParameters = {
  idleTimeoutSec: number;
  maxFileBytes: number;
  chunkBytes: number;
  windowBytes: number;
  maxTextBytes: number;
  capabilities: number;
};

export type TrustedDevice = {
  fingerprint: string;
  host: string;
  lastSeen: number;
};

export type PairingStateEvent = {
  state: PairingState;
  message?: string;
};

export type ApprovalRequiredEvent = {
  host: string;
};

export type PairingErrorEvent = {
  code?: number;
  message: string;
};

export type TrustedDevicesChangedEvent = {
  count: number;
};

/** Connection-level state for the live session (distinct from pairing state). */
export type ConnectionEvent = {
  status: "connected" | "disconnected";
  host?: string;
  reason?: string;
  transient?: boolean;
};

/** A text message. `delivered` is true only after the frame was written to the socket. */
export type TextEvent = {
  text: string;
  timestamp: number;
  direction: "incoming" | "outgoing";
  delivered?: boolean;
};

export type FileOfferEvent = {
  id: number;
  name: string;
  size: number;
  sha256: string;
  remoteName: string;
};

export type TransferDirection = "incoming" | "outgoing";
export type TransferStatus =
  | "offered"
  | "active"
  | "completed"
  | "failed"
  | "rejected"
  | "cancelled";

export type TransferSnapshot = {
  id: number;
  name: string;
  size: number;
  transferred: number;
  progress: number;
  direction: TransferDirection;
  status: TransferStatus;
  error?: string | null;
  updatedAt: number;
};

export type TransferCompleteEvent = {
  transfer: TransferSnapshot;
  ok: boolean;
  code: number;
  message: string;
  /** `content://` URI, or null when the file was not saved. */
  finalPath?: string | null;
  bytes: number;
  /** Present only when the file was verified and published to Downloads. */
  contentUri?: string | null;
  displayName?: string | null;
  mimeType?: string | null;
  size?: number | null;
  /** Folder label, e.g. `Downloads/HWB Link`. */
  relativePath?: string | null;
  /** Full location, e.g. `Downloads/HWB Link/report.pdf`. */
  fullLocation?: string | null;
};

/** Result of an Open/Share action from the native module. */
export type FileActionResult = "ok" | "no_app" | "invalid";

export type IdleWarningEvent = {
  seconds: number;
};

export type HumanBridgeEvents = {
  onState: (event: PairingStateEvent) => void;
  onApprovalRequired: (event: ApprovalRequiredEvent) => void;
  onError: (event: PairingErrorEvent) => void;
  onTrustedDevicesChanged: (event: TrustedDevicesChangedEvent) => void;
  onConnection: (event: ConnectionEvent) => void;
  onText: (event: TextEvent) => void;
  onFileOffer: (event: FileOfferEvent) => void;
  onTransfer: (event: TransferSnapshot) => void;
  onTransferComplete: (event: TransferCompleteEvent) => void;
  onIdleWarning: (event: IdleWarningEvent) => void;
};

declare class HumanBridgeClientNativeModule extends NativeModule<HumanBridgeEvents> {
  startPairing(qrJson: string, deviceName: string): Promise<SessionParameters>;
  approvePairing(): boolean;
  declinePairing(): boolean;
  disconnect(): void;
  getDeviceIdentity(): Promise<DeviceIdentity>;
  getTrustedDevices(): TrustedDevice[];
  removeTrustedDevice(fingerprint: string): boolean;
  isPairingActive(): boolean;
  /** Phase 2 live-session API. All throw if not connected. */
  isConnected(): boolean;
  sendText(text: string): void;
  /** `source` is a local file path or a content:// URI. */
  sendFile(source: string, displayName?: string): void;
  acceptFile(id: number): void;
  rejectFile(id: number): void;
  cancelTransfer(id: number): void;
  /** False only on API 24–28 with WRITE_EXTERNAL_STORAGE denied. */
  isReceiveStorageReady(): boolean;
  /** Deletes partial/pending records left behind by a crash. */
  cleanupStaleReceives(): void;
  openReceivedFile(uri: string, mimeType: string): FileActionResult;
  shareReceivedFile(uri: string, mimeType: string): FileActionResult;
}

let nativeModule: HumanBridgeClientNativeModule | null = null;

export function getHumanBridgeClient(): HumanBridgeClientNativeModule | null {
  if (Platform.OS !== "android") return null;
  if (!nativeModule) {
    nativeModule = requireNativeModule<HumanBridgeClientNativeModule>("HumanBridgeClient");
  }
  return nativeModule;
}

export const PROTOCOL_VERSION = 1;
export const CAPABILITY_TEXT = 0x01;
export const CAPABILITY_FILES = 0x02;
