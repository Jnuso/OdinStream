import { useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { api } from "./api";
import { authCallbackError, supabase } from "./auth";
import { DEMO_TOKEN, DEMO_VIEWER, isDemo } from "./demoMode";

type Setup = { id: string; status: "checking" | "needed" | "ready" | "error" };

export function useAppSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!supabase);
  const [recovery, setRecovery] = useState(false);
  const [authError, setAuthError] = useState(authCallbackError);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [attempt, setAttempt] = useState(0);
  const lastViewer = useRef<string | undefined>(undefined);
  const token = isDemo ? DEMO_TOKEN : session?.access_token ?? null;
  const viewerId = isDemo ? DEMO_VIEWER : session?.user.id ?? "";

  useEffect(() => {
    if (!supabase) return;
    if (authCallbackError) {
      window.history.replaceState(null, "", window.location.pathname + "#/account");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
    const hasCallback = new URLSearchParams(window.location.search).has("code");
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession);
      setAuthReady(true);
      if (lastViewer.current !== nextSession?.user.id) {
        setRecovery(false);
        setSetup(null);
      }
      if (event === "INITIAL_SESSION" && hasCallback && !nextSession) {
        setAuthError("This link couldn't be verified. Open a new link in the same browser where you requested it.");
        window.history.replaceState(null, "", window.location.pathname + "#/account");
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      }
      lastViewer.current = nextSession?.user.id;
      if (event === "PASSWORD_RECOVERY") {
        setRecovery(true);
        window.location.hash = "#/account";
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (isDemo || !token || !viewerId) return;
    let active = true;
    api<{ setup_complete: boolean }>("/api/me/setup", token)
      .then(data => {
        if (active) setSetup(previous => previous?.id === viewerId && previous.status === "ready"
          ? previous : { id: viewerId, status: data.setup_complete ? "ready" : "needed" });
      })
      .catch(() => {
        if (active) setSetup(previous => previous?.id === viewerId && previous.status !== "checking"
          ? previous : { id: viewerId, status: "error" });
      });
    return () => { active = false; };
  }, [token, viewerId, attempt]);

  return {
    session, token, viewerId, authReady, recovery, authError,
    setupStatus: isDemo ? "ready" : setup?.id === viewerId ? setup.status : "checking",
    retrySetup: () => { setSetup(null); setAttempt(value => value + 1); },
    finishSetup: () => setSetup({ id: viewerId, status: "ready" }),
    clearSession: () => setSession(null),
    dismissAuthError: () => setAuthError(null),
    finishRecovery: () => setRecovery(false),
  };
}
