import { supabase } from "./auth";

// Google sign-in is configured in the Supabase dashboard; enable the button with
// VITE_GOOGLE_SIGN_IN=true only once the provider is turned on there.
export const googleSignInEnabled = import.meta.env.VITE_GOOGLE_SIGN_IN === "true";

export function signInWithGoogle() {
  if (!supabase) return Promise.resolve({ error: new Error("Account access is not configured.") });
  return supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin + "/" } });
}

/** True when the account signs in only through an external provider and has no password. */
export function usesOnlyExternalSignIn(user: { app_metadata?: { providers?: unknown } } | null | undefined) {
  const providers = user?.app_metadata?.providers;
  return Array.isArray(providers) && providers.length > 0 && !providers.includes("email");
}
