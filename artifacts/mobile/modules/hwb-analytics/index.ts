import { NativeModule, requireNativeModule } from "expo";
import { Platform } from "react-native";

/**
 * Thin binding to the native Firebase Analytics SDK.
 *
 * Deliberately tiny: the native side owns the SDK and enforces the same event
 * and parameter allowlist as lib/analytics.ts. If the native module or Firebase
 * is unavailable (web build, missing google-services.json at build time), this
 * resolves to null and every caller degrades to a no-op. Analytics must never be
 * a reason the app fails to start.
 */
export type AnalyticsParams = Record<string, string | number | boolean>;

declare class HwbAnalyticsNative extends NativeModule {
  isAvailable(): boolean;
  /**
   * Persists the decision ("granted" | "denied" | null) and resolved region for
   * the next process start, where StartupPolicy applies it before Firebase
   * initialises. Without this, first_open would be resolved too late.
   */
  recordDecision(decision: string | null, region: string | null): boolean;
  setEnabled(enabled: boolean): boolean;
  logEvent(name: string, params: AnalyticsParams): boolean;
}

let native: HwbAnalyticsNative | null = null;

if (Platform.OS === "android") {
  try {
    native = requireNativeModule<HwbAnalyticsNative>("HwbAnalytics");
  } catch {
    native = null;
  }
}

export default native;
