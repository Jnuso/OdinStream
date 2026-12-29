import { libraryFilters, type LibraryFilter, type LibraryMedia } from "./libraryCache";
import type { MediaType } from "./social";

export const settingsSections = ["profile", "taste", "people", "data", "account"] as const;
export type SettingsSection = typeof settingsSections[number];
export type SearchFilter = MediaType | "actor" | "director" | "person" | "user";
export type Collection = LibraryFilter | "ratings" | "favorites";
export type CollectionSort = "recent" | "oldest" | "rating" | "name";
export type LibraryRoute = { name: "library"; status?: Collection; media?: LibraryMedia; hidden?: boolean;
  timeline?: boolean; q?: string; sort?: CollectionSort; unrated?: boolean };
export type SearchRoute = { name: "search"; query: string; filter?: SearchFilter; page?: number;
  genre?: string; year?: string; services?: boolean };
export type DiscoverRoute = { name: "discover"; media?: MediaType; shelf?: "trending" | "explore" | "gems" };
export type CreditRole = "acting" | "director" | "creator";
/** A title to attach in Messages: a movie or show, optionally one episode. */
export type MessageAttachRef = { mediaType: MediaType; id: number; season?: number; episode?: number };

export type Route =
  | { name: "home" | "stats" | "title-not-found" }
  | { name: "account"; profile?: string }
  | LibraryRoute
  | SearchRoute
  | DiscoverRoute
  | { name: "community"; tab: "following" | "everyone" }
  | { name: "community"; tab: "messages"; friend?: string; attach?: MessageAttachRef }
  | { name: "title"; mediaType: MediaType; id: number; section?: "progress"; sharedProfile?: string }
  | { name: "cast-crew"; id: number; role: CreditRole }
  | { name: "profile"; id: string; section: "overview" | "settings"; settingsSection?: SettingsSection };

export function routeToHash(route: Route): string {
  switch (route.name) {
    case "title-not-found": return "#/title/not-found";
    case "discover": {
      const params = new URLSearchParams();
      if (route.media) params.set("type", route.media);
      if (route.shelf) params.set("shelf", route.shelf);
      return `#/discover${params.size ? `?${params}` : ""}`;
    }
    case "library": {
      const query = new URLSearchParams();
      if (route.media && route.status !== "watching") query.set("type", route.media);
      if (route.hidden && route.status === "watched") query.set("hidden", "1");
      if (route.timeline && route.status === "watched") query.set("view", "timeline");
      if (route.q) query.set("q", route.q);
      if (route.sort) query.set("sort", route.sort);
      if (route.unrated && route.status === "ratings") query.set("unrated", "1");
      return `#/library${route.status ? `/${route.status}` : ""}${query.size ? `?${query}` : ""}`;
    }
    case "search": {
      if (!route.query) return "#/search";
      const params = new URLSearchParams({ q: route.query });
      if (route.filter) params.set("type", route.filter);
      if (route.page && route.page > 1) params.set("page", String(route.page));
      if (route.genre) params.set("genre", route.genre);
      if (route.year) params.set("year", route.year);
      if (route.services !== undefined) params.set("services", route.services ? "1" : "0");
      return `#/search?${params}`;
    }
    case "community": {
      if (route.tab !== "messages") return route.tab === "following" ? "#/community" : `#/community/${route.tab}`;
      const attach = route.attach ? [route.attach.mediaType, route.attach.id,
        ...(route.attach.season !== undefined && route.attach.episode !== undefined ? [route.attach.season, route.attach.episode] : [])].join(":") : "";
      return `#/community/messages${route.friend ? `/${route.friend}` : ""}${attach ? `?attach=${attach}` : ""}`;
    }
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

function messageAttach(value: string | null): MessageAttachRef | undefined {
  const [mediaType, id, season, episode, ...extra] = value?.split(":") ?? [];
  const titleId = catalogId(id);
  if (!titleId || extra.length || (mediaType !== "movie" && mediaType !== "tv")) return undefined;
  if (season === undefined && episode === undefined) return { mediaType, id: titleId };
  const seasonNumber = /^\d{1,4}$/.test(season ?? "") ? Number(season) : NaN;
  const episodeNumber = /^[1-9]\d{0,4}$/.test(episode ?? "") ? Number(episode) : NaN;
  if (mediaType !== "tv" || Number.isNaN(seasonNumber) || Number.isNaN(episodeNumber)) return { mediaType, id: titleId };
  return { mediaType, id: titleId, season: seasonNumber, episode: episodeNumber };
}

export function hashToRoute(hash: string): Route {
  const [path, query] = hash.replace(/^#/, "").split("?", 2);
  const [, name, first, second, third, ...rest] = path.replace(/\/$/, "").split("/");
  const params = new URLSearchParams(query);
  switch (name) {
    case "discover": {
      const media = params.get("type");
      const shelf = params.get("shelf");
      return { name, media: media === "tv" || media === "movie" ? media : undefined,
        shelf: shelf === "trending" || shelf === "explore" || shelf === "gems" ? shelf : undefined };
    }
    case "library": {
      const status = first === "paused" ? "watching" : first === "completed" || first === "dropped" ? "watched"
        : first === "ratings" || first === "favorites" ? first
        : libraryFilters.find(([value]) => value === first)?.[0];
      const type = params.get("type");
      const sort = params.get("sort");
      return { name, status, media: status !== "watching" && (type === "movie" || type === "tv") ? type : undefined,
        timeline: status === "watched" && params.get("view") === "timeline" || undefined,
        sort: sort === "oldest" || sort === "recent" || sort === "name" || sort === "rating" ? sort : undefined,
        q: params.get("q")?.slice(0, 200) || undefined,
        unrated: status === "ratings" && params.get("unrated") === "1" || undefined,
        hidden: status === "watched" && (first === "dropped" || params.get("hidden") === "1") || undefined };
    }
    case "stats": return { name };
    case "messages": return { name: "community", tab: "messages", friend: sharedProfileId(first), attach: messageAttach(params.get("attach")) };
    case "account": return { name, profile: sharedProfileId(params.get("profile")) };
    case "search": {
      const query = params.get("q")?.trim().slice(0, 200) ?? "";
      const type = params.get("type");
      const page = Number(params.get("page"));
      return { name, query,
        filter: type === "movie" || type === "tv" || type === "actor" || type === "director" ||
          type === "person" || type === "user" ? type : undefined,
        genre: params.get("genre")?.slice(0, 35) || undefined,
        year: params.get("year")?.match(/^\d{4}(-\d{4})?$/)?.[0],
        services: params.get("services") === "1" ? true : params.get("services") === "0" ? false : undefined,
        page: Number.isInteger(page) && page > 1 && page <= 500 ? page : undefined };
    }
    case "community": {
      if (first === "messages") {
        return { name, tab: "messages", friend: sharedProfileId(second), attach: messageAttach(params.get("attach")) };
      }
      if (first === "shared-titles") return { name, tab: "messages" };
      return { name, tab: first === "everyone" ? "everyone" : "following" };
    }
    case "feed":
    case "activity": {
      const view = first ?? params.get("feed");
      if (view === "inbox") return { name: "community", tab: "messages" };
      const tab = view === "public" || view === "everyone" ? "everyone" : "following";
      return { name: "community", tab };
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
