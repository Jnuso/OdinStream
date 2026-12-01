import { api } from "./api";
import { createPageCache } from "./pageCache";

export type SavedEntry = { id: string; media_type: "movie" | "tv"; tmdb_id: number; status: string };
export type LibraryPage = { items: SavedEntry[]; next_offset?: number | null };

export const libraryFilters = [
  ["all", "All titles"],
  ["watching", "Watching"],
  ["watchlist", "Watchlist"],
  ["watched", "Watched"],
  ["paused", "Paused"],
  ["dropped", "Dropped"],
  ["completed", "Completed"],
] as const;
export type LibraryFilter = typeof libraryFilters[number][0];
export const viewingStatuses = {
  movie: ["watchlist", "watched"],
  tv: ["watchlist", "watching", "completed", "paused", "dropped"],
} as const;
export const viewingStatusLabels: Record<string, string> = Object.fromEntries(libraryFilters);

export function fetchLibraryPage(token: string | null, filter: LibraryFilter, offset = 0) {
  const query = new URLSearchParams({ offset: String(offset) });
  if (filter !== "all") query.set("status", filter);
  return api<LibraryPage>(`/api/me/saved-titles?${query}`, token ?? undefined);
}

export function createLibraryCache(token: string | null) {
  const inProgress = createPageCache(() => api<LibraryPage>(
    "/api/me/saved-titles?group=in-progress&limit=6", token ?? undefined,
  ));
  const pages = {
    all: createPageCache(() => fetchLibraryPage(token, "all")),
    watching: createPageCache(() => fetchLibraryPage(token, "watching")),
    watchlist: createPageCache(() => fetchLibraryPage(token, "watchlist")),
    watched: createPageCache(() => fetchLibraryPage(token, "watched")),
    paused: createPageCache(() => fetchLibraryPage(token, "paused")),
    dropped: createPageCache(() => fetchLibraryPage(token, "dropped")),
    completed: createPageCache(() => fetchLibraryPage(token, "completed")),
  };
  return {
    pages,
    inProgress,
    invalidate() {
      for (const page of Object.values(pages)) page.invalidate();
      inProgress.invalidate();
    },
  };
}
