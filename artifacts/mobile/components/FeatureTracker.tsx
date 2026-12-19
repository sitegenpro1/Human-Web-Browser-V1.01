import { usePathname } from "expo-router";
import { useEffect, useRef } from "react";

import { trackFeature, type Feature } from "@/lib/analytics";

/**
 * Emits one `feature_used` event per feature per app session.
 *
 * Driven from the router pathname rather than sprinkled through screens, so
 * coverage cannot silently drift when a screen is refactored. The mapping below
 * is the complete allowlist — any route not listed emits nothing, and the value
 * sent is always one of the enum tokens, never the path itself.
 */
const ROUTE_FEATURE: Record<string, Feature> = {
  "/tabs-overview": "tabs",
  "/bookmarks": "bookmarks",
  "/history": "history",
  "/vault": "vault",
  "/firewall": "firewall",
  "/scanner": "scanner",
  "/downloads": "downloads",
  "/research": "research",
  "/human-bridge": "hwb_link",
  "/human-bridge-device": "hwb_link",
  "/settings": "settings",
  "/privacy": "privacy",
};

export function FeatureTracker() {
  const pathname = usePathname();
  const seen = useRef<Set<Feature>>(new Set());

  useEffect(() => {
    if (!pathname) return;
    const feature = ROUTE_FEATURE[pathname];
    if (!feature) return;
    if (seen.current.has(feature)) return;
    seen.current.add(feature);
    trackFeature(feature);
  }, [pathname]);

  return null;
}
