import { createContext, useContext, useEffect, useState, type ReactNode, type Ref } from "react";
import type { createPreferencesCache } from "../data/preferencesCache";
import { isDemo } from "../data/demoMode";

type ServicesFilter = { enabled: boolean; setEnabled: (enabled: boolean) => void; ready: boolean };
const ServicesFilterContext = createContext<ServicesFilter | null>(null);

export function ServicesFilterProvider({ viewerId, preferences, children }: {
  viewerId: string; preferences?: ReturnType<typeof createPreferencesCache>; children: ReactNode;
}) {
  const storageKey = `odin:services-only:${viewerId}`;
  const [choice, setChoice] = useState<boolean | undefined>(() => {
    try {
      const saved = (isDemo ? sessionStorage : localStorage).getItem(storageKey);
      if (isDemo && saved === null) return false;
      return saved === "true" ? true : saved === "false" ? false : undefined;
    } catch { return undefined; }
  });
  const [defaults, setDefaults] = useState(() => preferences?.peekFresh());
  const [ready, setReady] = useState(() => !preferences || Boolean(preferences.peekFresh()));
  useEffect(() => {
    if (!preferences) return;
    let active = true;
    void preferences.load().then(data => { if (active) setDefaults(data); })
      .catch(() => {}).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [preferences]);
  function setEnabled(enabled: boolean) {
    setChoice(enabled);
    try { (isDemo ? sessionStorage : localStorage).setItem(storageKey, String(enabled)); } catch { /* Storage is optional. */ }
  }
  const enabled = choice ?? Boolean((preferences?.peekFresh() ?? defaults)?.streaming_services?.length);
  return <ServicesFilterContext value={{ enabled, setEnabled, ready: choice !== undefined || ready }}>
    {children}
  </ServicesFilterContext>;
}

export function useServicesFilter() {
  return useContext(ServicesFilterContext);
}

export function ServicesFilterToggle({ enabled, onChange, disabled, compact, buttonRef }: {
  enabled: boolean; onChange: (enabled: boolean) => void; disabled?: boolean; compact?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return <button ref={buttonRef} type="button" className={compact ? "service-chip" : "secondary"}
    aria-pressed={enabled} disabled={disabled} onClick={() => onChange(!enabled)}>
    {compact ? "On my services" : `Filter by my streaming services: ${enabled ? "On" : "Off"}`}
  </button>;
}
