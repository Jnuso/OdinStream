import { AuthClient } from "@supabase/supabase-js";

// The browser only uses Auth. Catalog and library requests go through FastAPI.
export function createAuthClient(origin: string, publishableKey: string) {
  const project = new URL(origin.endsWith("/") ? origin : origin + "/");
  return new AuthClient({
    url: new URL("auth/v1", project).href,
    headers: { apikey: publishableKey, Authorization: `Bearer ${publishableKey}` },
    // Match supabase-js so existing sessions and PKCE callbacks survive an upgrade.
    storageKey: `sb-${project.hostname.split(".")[0]}-auth-token`,
    flowType: "pkce",
  });
}
