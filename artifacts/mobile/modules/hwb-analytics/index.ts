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
 *
 * There is no native startup hook and no native consent store: collection starts
 * disabled, and only the JS policy (lib/analytics.ts) turns it on after reading
 * the stored decision. See the module's AndroidManifest.xml for why.
 */
export type AnalyticsParams = Record<string, string | number | boolean>;

declare class HwbAnalyticsNative extends NativeModule {
  isAvailable(): boolean;
  /**
   * True when this installation has never logged `hwb_first_install` and is a
   * genuine first install. False for every upgraded install.
   */
  shouldRecordFirstInstall(): boolean;
  /** Marks the install event as sent, so it is logged at most once. */
  markInstallRecorded(): boolean;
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
