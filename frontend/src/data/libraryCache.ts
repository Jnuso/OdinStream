import { api } from "./api";
import { createPageCache } from "./pageCache";

export type SavedEntry = { id: string; media_type: "movie" | "tv"; tmdb_id: number; status: string };
export type LibraryPage = { items: SavedEntry[]; next_offset?: number | null };

export const libraryFilters = [
  ["watching", "Watching"],
  ["watchlist", "Watchlist"],
  ["watched", "Watched"],
] as const;
export type LibraryFilter = typeof libraryFilters[number][0];
export type LibraryMedia = SavedEntry["media_type"];

export const viewingStatuses = {
  movie: ["watchlist", "watched"],
  tv: ["watchlist", "watching", "completed", "paused", "dropped"],
} as const;
export const viewingStatusLabels: Record<string, string> = {
  watchlist: "Watchlist", watching: "Watching", watched: "Watched",
  completed: "Watched", paused: "Paused", dropped: "Stopped",
};

export function fetchLibraryPage(token: string | null, filter: LibraryFilter, offset = 0,
  media?: LibraryMedia, hidden = false) {
  const query = new URLSearchParams({ offset: String(offset) });
  if (hidden) query.set("status", "dropped");
  else if (filter === "watchlist") query.set("status", "watchlist");
  else query.set("group", filter === "watching" ? "in-progress" : "finished");
  if (media) query.set("media_type", media);
  return api<LibraryPage>(`/api/me/saved-titles?${query}`, token ?? undefined);
}

export function createLibraryCache(token: string | null) {
  const inProgress = createPageCache(() => api<LibraryPage>(
    "/api/me/saved-titles?group=in-progress&limit=6", token ?? undefined,
  ));
  const pages = new Map<string, ReturnType<typeof createPageCache<LibraryPage>>>();
  return {
    page(filter: LibraryFilter, media?: LibraryMedia, hidden = false) {
      const key = JSON.stringify([filter, media, hidden]);
      const existing = pages.get(key);
      if (existing) return existing;
      const page = createPageCache(() => fetchLibraryPage(token, filter, 0, media, hidden));
      pages.set(key, page);
      return page;
    },
    inProgress,
    invalidate() {
      for (const page of pages.values()) page.invalidate();
      inProgress.invalidate();
    },
  };
}
