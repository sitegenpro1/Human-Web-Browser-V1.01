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

export type HumanBridgeEvents = {
  onState: (event: PairingStateEvent) => void;
  onApprovalRequired: (event: ApprovalRequiredEvent) => void;
  onError: (event: PairingErrorEvent) => void;
  onTrustedDevicesChanged: (event: TrustedDevicesChangedEvent) => void;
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
