// This marker is local to the sample viewer and must never become an HTTP credential.
export const DEMO_TOKEN = "local-demo-only";
export const DEMO_VIEWER = "demo";
export const DEMO_URL = "/?demo=1#/home";
export const DEMO_STORAGE = "odin:demo:v1";

export function demoLocation(search: string, hash: string) {
  const query = new URLSearchParams(search);
  return query.get("demo") === "1" && !query.has("code") && !query.has("error_description")
    && (!hash || hash.startsWith("#/"));
}
export const isDemo = typeof window !== "undefined" && demoLocation(window.location.search, window.location.hash);

export function resetDemo() {
  try {
    sessionStorage.removeItem(DEMO_STORAGE);
    sessionStorage.removeItem(`odin:services-only:${DEMO_VIEWER}`);
  } catch { /* The in-memory copy will reset on reload. */ }
  window.history.replaceState(null, "", DEMO_URL);
  window.location.reload();
}
