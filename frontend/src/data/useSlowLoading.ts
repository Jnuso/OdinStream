import { useEffect, useState } from "react";

export const wakingUpMessage = "Waking up the server…";

export function useSlowLoading(enabled: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => setSlow(true), 4_000);
    return () => window.clearTimeout(timer);
  }, [enabled]);
  return slow;
}
