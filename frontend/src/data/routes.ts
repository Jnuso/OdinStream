import { libraryFilters, type LibraryFilter, type LibraryMedia } from "./libraryCache";
import type { MediaType } from "./social";

export const settingsSections = ["profile", "taste", "people", "data", "account"] as const;
export type SettingsSection = typeof settingsSections[number];
export type SearchFilter = MediaType | "person";
export type CreditRole = "acting" | "director" | "creator";

export type Route =
  | { name: "home" | "stats" | "title-not-found" }
  | { name: "account"; profile?: string }
  | { name: "library"; status?: LibraryFilter; media?: LibraryMedia; hidden?: boolean }
  | { name: "search"; query: string; filter?: SearchFilter; page?: number }
  | { name: "activity"; tab: "following" | "everyone" | "inbox" }
  | { name: "title"; mediaType: MediaType; id: number; section?: "progress"; sharedProfile?: string }
  | { name: "cast-crew"; id: number; role: CreditRole }
  | { name: "profile"; id: string; section: "overview" | "settings"; settingsSection?: SettingsSection };

export function routeToHash(route: Route): string {
  switch (route.name) {
    case "title-not-found": return "#/title/not-found";
    case "library": {
      const query = new URLSearchParams();
      if (route.media && route.status !== "watching") query.set("type", route.media);
      if (route.hidden && route.status === "watched") query.set("hidden", "1");
      return `#/library${route.status ? `/${route.status}` : ""}${query.size ? `?${query}` : ""}`;
    }
    case "search": {
      if (!route.query) return "#/search";
      const params = new URLSearchParams({ q: route.query });
      if (route.filter) params.set("type", route.filter);
      if (route.page && route.page > 1) params.set("page", String(route.page));
      return `#/search?${params}`;
    }
    case "activity": return route.tab === "following" ? "#/activity" : `#/activity/${route.tab}`;
    case "account": return `#/account${route.profile ? `?profile=${route.profile}` : ""}`;
    case "title": return `#/title/${route.mediaType}/${route.id}${route.section ? "/progress" : ""}${route.sharedProfile ? `?profile=${route.sharedProfile}` : ""}`;
    case "cast-crew": return `#/cast-crew/${route.id}/${route.role}`;
    case "profile": return `#/profile/${route.id}${route.section === "settings"
      ? `/settings${route.settingsSection ? `/${route.settingsSection}` : ""}` : ""}`;
    default: return `#/${route.name}`;
  }
}

export function sharedProfileId(value: string | null | undefined) {
  return value && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : undefined;
}

function catalogId(value: string | undefined) {
  if (!value || !/^[1-9]\d{0,9}$/.test(value)) return null;
  const id = Number(value);
  return id <= 2147483647 ? id : null;
}

export function hashToRoute(hash: string): Route {
  const [path, query] = hash.replace(/^#/, "").split("?", 2);
  const [, name, first, second, third, ...rest] = path.replace(/\/$/, "").split("/");
  const params = new URLSearchParams(query);
  switch (name) {
    case "library": {
      const status = first === "paused" ? "watching" : first === "completed" || first === "dropped" ? "watched"
        : libraryFilters.find(([value]) => value === first)?.[0];
      const type = params.get("type");
      return { name, status, media: status !== "watching" && (type === "movie" || type === "tv") ? type : undefined,
        hidden: status === "watched" && (first === "dropped" || params.get("hidden") === "1") || undefined };
    }
    case "stats": return { name };
    case "account": return { name, profile: sharedProfileId(params.get("profile")) };
    case "search": {
      const query = params.get("q")?.trim().slice(0, 200) ?? "";
      const type = params.get("type");
      const page = Number(params.get("page"));
      return { name, query,
        filter: type === "movie" || type === "tv" || type === "person" ? type : undefined,
        page: Number.isInteger(page) && page > 1 && page <= 500 ? page : undefined };
    }
    case "feed":
    case "activity": {
      const view = first ?? params.get("feed");
      const tab = view === "public" || view === "everyone" ? "everyone" : view === "inbox" ? "inbox" : "following";
      return { name: "activity", tab };
    }
    case "title": {
      const id = catalogId(second);
      if (!id || rest.length || (first !== "movie" && first !== "tv") ||
        (third !== undefined && (first !== "tv" || third !== "progress"))) return { name: "title-not-found" };
      return { name, mediaType: first, id, section: third === "progress" ? third : undefined, sharedProfile: sharedProfileId(params.get("profile")) };
    }
    case "cast-crew": {
      const id = catalogId(first);
      if (id && !third && (second === "acting" || second === "director" || second === "creator")) {
        return { name, id, role: second };
      }
      return { name: "home" };
    }
    case "profile": {
      const id = first && /^[0-9a-f-]{36}$/i.test(first) ? first : "me";
      if (id === "me" && (second === "settings" || second === "tastes")) {
        const settingsSection = second === "tastes" || third === "recommendations" ? "taste"
          : settingsSections.find(section => section === third);
        return { name, id, section: "settings", settingsSection };
      }
      return { name, id, section: "overview" };
    }
    default: return { name: "home" };
  }
}
