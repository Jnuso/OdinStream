import { useEffect, useSyncExternalStore } from "react";
import { hashToRoute, routeToHash, settingsSections, type Route, type SettingsSection } from "./routes";

export type ProfileSection = "overview" | "settings";
export const profileSettingsSections = settingsSections;
export type ProfileSettingsSection = SettingsSection;

function scrollKey(hash: string, entry?: string) {
  return `odin:scroll:${entry ? `entry:${entry}` : routeToHash(hashToRoute(hash))}`;
}

function scrollEntry() {
  const existing = window.history.state?.odinScrollId;
  if (typeof existing === "string") return existing;
  const id = crypto.randomUUID();
  window.history.replaceState({ ...window.history.state, odinScrollId: id }, "");
  return id;
}

function saveScroll(hash: string, position: number, entry: string) {
  try { sessionStorage.setItem(scrollKey(hash, entry), String(position)); } catch { /* Storage is optional. */ }
}

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export function navigateRoute(next: Route, replace = false) {
  const current = hashToRoute(window.location.hash);
  const sameSettingsPage = current.name === "profile" && current.section === "settings"
    && next.name === "profile" && next.section === "settings" && current.id === next.id;
  writeHash(routeToHash(next), replace, sameSettingsPage);
}

function writeHash(hash: string, replace: boolean, preserveScroll = false) {
  if (window.location.hash === hash) return;
  if (!replace) {
    saveScroll(window.location.hash || "#/home", document.documentElement.scrollTop, scrollEntry());
    const from = hashToRoute(window.location.hash).name;
    const section = ["home", "library", "discover", "community"].includes(from) ? from :
      from === "stats" ? "library" : window.history.state?.odinSection;
    window.history.pushState({ odinPreviousRoute: true, odinScrollId: crypto.randomUUID(),
      odinFrom: from, odinSection: section }, "", hash);
    if (!preserveScroll) document.documentElement.scrollTop = 0;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    return;
  }
  window.history.replaceState(window.history.state, "", hash);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

export function useRoute() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const route = hashToRoute(hash);
  useEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = "manual";
    let cancelRestore = () => {};
    let displayedHash = location.hash;
    let displayedEntry = scrollEntry();
    const rememberRoute = () => {
      displayedHash = location.hash;
      displayedEntry = scrollEntry();
    };
    function restore() {
      saveScroll(displayedHash, document.documentElement.scrollTop, displayedEntry);
      cancelRestore();
      const hash = location.hash;
      displayedHash = hash;
      displayedEntry = scrollEntry();
      let top = 0;
      try {
        const saved = sessionStorage.getItem(scrollKey(hash, displayedEntry)) ?? sessionStorage.getItem(scrollKey(hash));
        top = Number(saved) || 0;
      } catch { /* Storage is optional. */ }
      const root = document.documentElement;
      let active = true;
      const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(apply);
      const frame = requestAnimationFrame(apply);
      const timeout = window.setTimeout(cancel, 2000);
      function cancel() {
        active = false;
        observer?.disconnect();
        cancelAnimationFrame(frame);
        window.clearTimeout(timeout);
        window.removeEventListener("wheel", cancel);
        window.removeEventListener("touchstart", cancel);
        window.removeEventListener("keydown", cancelOnKey);
        window.removeEventListener("pointerdown", cancel);
      }
      function cancelOnKey(event: KeyboardEvent) {
        if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) cancel();
      }
      function apply() {
        if (!active) return;
        if (location.hash !== hash) { cancel(); return; }
        root.scrollTop = top;
        // The outgoing page may still be tall enough before React renders the
        // destination's loading state. Keep watching subsequent layout changes.
      }
      cancelRestore = cancel;
      observer?.observe(document.body);
      window.addEventListener("wheel", cancel, { passive: true });
      window.addEventListener("touchstart", cancel, { passive: true });
      window.addEventListener("keydown", cancelOnKey);
      window.addEventListener("pointerdown", cancel, { passive: true });
    }
    window.addEventListener("popstate", restore);
    window.addEventListener("hashchange", rememberRoute);
    return () => {
      cancelRestore();
      history.scrollRestoration = previous;
      window.removeEventListener("popstate", restore);
      window.removeEventListener("hashchange", rememberRoute);
    };
  }, []);
  const canonical = routeToHash(route);
  useEffect(() => {
    // Auth callbacks can use a fragment without a route path.
    if (hash === window.location.hash && hash.startsWith("#/") && route.name !== "title-not-found") {
      writeHash(canonical, true);
    }
  }, [hash, canonical, route.name]);
  return { route, navigate: navigateRoute };
}

export function goBack() {
  if (window.history.state?.odinPreviousRoute) window.history.back();
  else navigateRoute({ name: "home" }, true);
}

export function backLabel() {
  const previous: Route["name"] | undefined = window.history.state?.odinFrom;
  const labels: Partial<Record<Route["name"], string>> = {
    home: "Home", library: "Library", discover: "Discover", community: "Community",
    search: "results", "cast-crew": "credits", stats: "Statistics", profile: "profile",
  };
  const destination = previous && labels[previous];
  return destination ? `Back to ${destination}` : "Back";
}
