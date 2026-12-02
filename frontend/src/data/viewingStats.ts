import { api } from "./api";

export type CatalogStats = { minutes: number; runtime_titles: number; genre_titles: number; genres: { name: string; count: number }[] };
export type StatsPage = {
  titles: number;
  movies: number;
  shows: number;
  ratings: { stars: number; count: number }[];
  catalog: CatalogStats;
  next_offset: number | null;
};

export function fetchViewingStats(token: string, offset = 0, signal?: AbortSignal) {
  return api<StatsPage>(`/api/me/stats?offset=${offset}`, token, { signal });
}
