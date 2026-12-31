import { api } from "./api";
import { createPageCache, createPageGroup } from "./pageCache";
import type { CollectionSort } from "./routes";
import type { MediaType, TitleSummary } from "./social";
import type { Statistics, Period } from "./statistics";

export type EpisodeRef = { season_number: number; episode_number: number };
export type EpisodeBatch = {
  tmdb_id: number; season_number: number;
  episodes: { id: string; episode_number: number }[];
  watched_at?: string | null;
};
export type Play = {
  id: string; media_type: MediaType; tmdb_id: number; watched_at: string | null; logged_at: string;
  season_number: number | null; episode_number: number | null; episode_name: string | null;
  still_path: string | null; minutes: number | null; rating: number | null; note: string | null;
  name?: string | null; poster_path?: string | null; release_date?: string | null; backdrop_path?: string | null;
  rewatch?: boolean;
};
export type LibraryItem = Omit<TitleSummary, "name" | "overview"> & {
  name: string | null; entry_id: string | null; status: string | null; updated_at: string | null;
  queued_at: string | null; favorite_at: string | null; needs_metadata: boolean;
  plays: number; last_id: string | null; season_number: number | null; episode_number: number | null;
  season_watched: number; caught_up?: boolean;
  episode_runs?: [season: number, first: number, last: number][] | null;
  last_activity: string | null; last_watched_at: string | null;
  rating: number | null; rating_source: "private" | "review" | "show" | null; rating_id: string | null;
  rated_episodes: number; episode_average: number | null; rated_at: string | null;
};
export type TitleRef = Pick<TitleSummary, "media_type" | "id">;
export type WatchChanges = Partial<Pick<Play, "rating" | "note" | "watched_at">>;
export type Page<T> = { items: T[]; next_offset: number | null };
export type TimelineQuery = { media?: MediaType; id?: number; q?: string; sort?: CollectionSort; rated?: boolean; limit?: number };

export const titleKey = (title: TitleRef) => `${title.media_type}:${title.id}`;
export const kind = (media: MediaType) => media === "movie" ? "Movie" : "TV show";
export const episodeLabel = (season: number, episode: number) => `S${season} E${episode}`;
export function asTitle(item: LibraryItem | Play): TitleSummary {
  const id = "tmdb_id" in item ? item.tmdb_id : item.id;
  return { media_type: item.media_type, id, name: item.name || `${kind(item.media_type)} · TMDB ${id}`,
    poster_path: item.poster_path ?? null, backdrop_path: item.backdrop_path,
    release_date: item.release_date ?? null, overview: "" };
}

export async function readCollection(token: string): Promise<LibraryItem[]> {
  const result = new Map<string, LibraryItem>();
  let offset: number | null = 0;
  while (offset !== null) {
    const page: Page<LibraryItem> = await api(`/api/me/collection${offset ? `?offset=${offset}` : ""}`, token);
    for (const item of page.items) result.set(titleKey(item), item);
    if (!page.next_offset || page.next_offset <= offset) break;
    offset = page.next_offset;
  }
  return [...result.values()];
}

export function timelinePath(query: TimelineQuery, offset = 0) {
  const params = new URLSearchParams();
  if (query.media) params.set("media_type", query.media);
  if (query.id) params.set("tmdb_id", String(query.id));
  if (query.q) params.set("q", query.q);
  if (query.sort) params.set("sort", query.sort);
  if (query.rated !== undefined) params.set("rated", String(query.rated));
  if (query.limit) params.set("limit", String(query.limit));
  if (offset) params.set("offset", String(offset));
  return `/api/me/watches${params.size ? `?${params}` : ""}`;
}

export function createTrackingCache(token: string) {
  const index = createPageCache(() => readCollection(token));
  const timelines = createPageGroup(path => api<Page<Play>>(path, token), 24);
  const progress = createPageGroup(async id => {
    const { items } = await api<{ items: EpisodeRef[] }>(`/api/me/saved-titles/${id}/episodes`, token);
    return new Set(items.map(row => episodeLabel(row.season_number, row.episode_number)));
  }, 24);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const ranges = createPageGroup(period =>
    api<Statistics>(`/api/me/statistics?${new URLSearchParams({ period, tz: timezone })}`, token), 4);
  return {
    index,
    timeline: (query: TimelineQuery, offset = 0) => timelines.get(timelinePath(query, offset)),
    episodes: progress.get,
    stats: (period: Period) => ranges.get(period),
    invalidateMetadata() { ranges.invalidate(); timelines.invalidate(); },
    async refreshTitle(title: TitleRef, activity: boolean) {
      const key = titleKey(title);
      const snapshot = index.peekFresh();
      const prior = snapshot?.find(item => titleKey(item) === key);
      if (activity) {
        timelines.invalidate();
        ranges.invalidate();
        if (prior?.entry_id) progress.invalidate(prior.entry_id);
      }
      if (!snapshot) return false;
      try {
        const path = `/api/me/collection?media_type=${title.media_type}&tmdb_id=${title.id}`;
        const { items } = await api<Page<LibraryItem>>(path, token);
        if (items.length > 1 || (items.length && titleKey(items[0]) !== key)) return false;
        // Merge into the current snapshot, so two independent saves can finish in either order.
        return index.update(rows => [...items, ...rows.filter(row => titleKey(row) !== key)]);
      } catch {
        // The write committed. Fall back to a complete read, never replay the write.
        return false;
      }
    },
    invalidate() {
      index.invalidate();
      timelines.invalidate();
      ranges.invalidate();
      progress.invalidate();
    },
  };
}

export function postWatch(token: string, title: TitleRef, id: string, episode?: EpisodeRef, changes?: WatchChanges) {
  return api<Play>("/api/me/watches", token, { method: "POST", body: JSON.stringify({
    media_type: title.media_type, tmdb_id: title.id, id,
    season_number: episode?.season_number, episode_number: episode?.episode_number, ...changes,
  }) });
}
export function postEpisodeBatch(token: string, batch: EpisodeBatch, undo = false) {
  return api(`/api/me/watches/batch${undo ? "/undo" : ""}`, token, {
    method: "POST", body: JSON.stringify(batch),
  });
}

export function patchWatch(token: string, id: string, changes: WatchChanges) {
  return api<Play>(`/api/me/watches/${id}`, token, { method: "PATCH", body: JSON.stringify(changes) });
}
export function removeWatch(token: string, id: string, undo = false) {
  return api<void>(`/api/me/watches/${id}${undo ? "?undo=true" : ""}`, token, { method: "DELETE" });
}
