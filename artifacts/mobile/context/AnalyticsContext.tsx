import React, { createContext, useCallback, useContext, useEffect, useState } from "react";

import {
  currentDecision,
  dismissNotice,
  initAnalytics,
  isEnabled,
  setDecision,
  shouldShowNotice,
  type AnalyticsPolicyState,
  type ConsentDecision,
} from "@/lib/analytics";

/**
 * Holds the analytics policy for the whole app.
 *
 * There is no consent modal. `initAnalytics()` resolves the policy (stored
 * decision, else device region) and applies it to the native SDK before any
 * event can be sent. In regions that require prior consent, or when the region
 * cannot be determined, collection stays OFF and `showNotice` turns true so a
 * non-blocking inline notice can offer the opt-in. Nothing is ever gated behind
 * that notice — the browser is fully usable without touching it.
 */
type AnalyticsContextValue = {
  ready: boolean;
  decision: ConsentDecision | null;
  enabled: boolean;
  requiresOptIn: boolean;
  showNotice: boolean;
  policy: AnalyticsPolicyState;
  decide: (decision: ConsentDecision) => Promise<void>;
  dismiss: () => Promise<void>;
};

const DEFAULT_POLICY: AnalyticsPolicyState = {
  enabled: false,
  requiresOptIn: true,
  reason: "unknown_region",
  region: null,
};

const AnalyticsContext = createContext<AnalyticsContextValue>({
  ready: false,
  decision: null,
  enabled: false,
  requiresOptIn: true,
  showNotice: false,
  policy: DEFAULT_POLICY,
  decide: async () => {},
  dismiss: async () => {},
});

export function AnalyticsProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [policy, setPolicy] = useState<AnalyticsPolicyState>(DEFAULT_POLICY);
  const [decision, setDecisionState] = useState<ConsentDecision | null>(null);
  const [showNotice, setShowNotice] = useState(false);

  useEffect(() => {
    let alive = true;
    initAnalytics()
      .then((resolved) => {
        if (!alive) return;
        setPolicy(resolved);
        setDecisionState(currentDecision());
        setShowNotice(shouldShowNotice());
        setReady(true);
      })
      .catch(() => {
        // A policy failure must never keep the app from starting. Falling back
        // to "off, requires opt-in" is the conservative default.
        if (alive) {
          setPolicy(DEFAULT_POLICY);
          setShowNotice(false);
          setReady(true);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  const decide = useCallback(async (next: ConsentDecision) => {
    setDecisionState(next);
    setShowNotice(false);
    const resolved = await setDecision(next);
    setPolicy(resolved);
  }, []);

  const dismiss = useCallback(async () => {
    setShowNotice(false);
    await dismissNotice();
  }, []);

  return (
    <AnalyticsContext.Provider
      value={{
        ready,
        decision,
        enabled: ready ? isEnabled() && policy.enabled : false,
        requiresOptIn: policy.requiresOptIn,
        showNotice,
        policy,
        decide,
        dismiss,
      }}
    >
      {children}
    </AnalyticsContext.Provider>
  );
}

export function useAnalytics() {
  return useContext(AnalyticsContext);
}
