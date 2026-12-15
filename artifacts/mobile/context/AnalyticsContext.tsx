import React, { createContext, useCallback, useContext, useEffect, useState } from "react";

import { loadConsent, setConsent, type ConsentDecision } from "@/lib/analytics";

/**
 * Holds the analytics consent decision for the whole app.
 *
 * `ready` is false until the stored decision has been read, and the consent
 * prompt only appears once it is true — otherwise the dialog would flash for
 * users who already answered it.
 */
type AnalyticsContextValue = {
  ready: boolean;
  decision: ConsentDecision | null;
  enabled: boolean;
  decide: (decision: ConsentDecision) => Promise<void>;
};

const AnalyticsContext = createContext<AnalyticsContextValue>({
  ready: false,
  decision: null,
  enabled: false,
  decide: async () => {},
});

export function AnalyticsProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [decision, setDecision] = useState<ConsentDecision | null>(null);

  useEffect(() => {
    let alive = true;
    loadConsent()
      .then((stored) => {
        if (!alive) return;
        setDecision(stored);
        setReady(true);
      })
      .catch(() => {
        if (alive) setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const decide = useCallback(async (next: ConsentDecision) => {
    setDecision(next);
    await setConsent(next);
  }, []);

  return (
    <AnalyticsContext.Provider
      value={{ ready, decision, enabled: decision === "granted", decide }}
    >
      {children}
    </AnalyticsContext.Provider>
  );
}

export function useAnalytics() {
  return useContext(AnalyticsContext);
}
