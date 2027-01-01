import type { createAuthClient } from "./authClient";
import { isDemo } from "./demoMode";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

// Capture callback failures before the auth client can process the URL.
const fragment = new URLSearchParams(window.location.hash.slice(1));
const query = new URLSearchParams(window.location.search);
export const authCallbackError = fragment.has("error_description") || query.has("error_description")
  ? "This sign-in, confirmation, or recovery link is invalid or has expired. Request a new link."
  : null;

// A single promise for the page lifetime, even under Strict Mode. The demo
// never loads the SDK or reads any connected viewer's persisted session.
export let supabase: { auth: ReturnType<typeof createAuthClient> } | null = null;
export const authStartup = !isDemo && url && key
  ? import("./authClient").then(({ createAuthClient }) => {
    // Construction starts PKCE handling. Wait for the session hook to subscribe
    // so a fast password-recovery callback cannot finish during Suspense.
    let client: ReturnType<typeof createAuthClient> | undefined;
    supabase = { get auth() { return client ??= createAuthClient(url, key); } };
  })
  : null;
