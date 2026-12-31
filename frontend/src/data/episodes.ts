import { cachedCatalog, seasonPath, titleDetailsPath } from "./catalogCache";
import type { Details } from "../pages/useTitlePageData";
import type { LibraryItem, EpisodeRef } from "./tracking";

export type Episode = {
  episode_number: number; name: string | null; air_date?: string | null; runtime?: number | null;
  overview?: string; still_path?: string | null; directors?: { id: number; name: string; profile_path: string | null }[];
};
export type NextEpisode = Episode & EpisodeRef & { show: Details; earlier?: boolean };

export function seasonEpisodes(id: number, season: number) {
  return cachedCatalog<{ episodes: Episode[] }>(seasonPath(id, season)).then(data => {
    if (!Array.isArray(data.episodes)) throw new Error("No episode information is available.");
    return data.episodes;
  });
}

export function calendarDay(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function hasAired(episode: Episode, season: number, latest?: EpisodeRef | null, today = calendarDay()) {
  if (episode.air_date) return episode.air_date <= today;
  // Older catalogs sometimes omit air dates. A known release boundary
  // distinguishes those episodes from announced, undated future ones.
  return !latest || !latest.season_number || season < latest.season_number ||
    season === latest.season_number && episode.episode_number <= latest.episode_number;
}

export async function nextEpisode(item: LibraryItem, today = calendarDay()): Promise<NextEpisode | null> {
  if (item.caught_up) return null;
  const show = await cachedCatalog<Details>(titleDetailsPath("tv", item.id));
  const last = item.season_number || 1;
  const latest = show.last_episode_to_air;
  const runs = item.episode_runs ?? [];
  const boundary = latest?.season_number && (!show.next_episode_air_date || show.next_episode_air_date > today)
    ? latest : undefined;
  const seasons = show.seasons.filter(s => s.season_number > 0 && s.episode_count > 0 &&
    (!boundary || s.season_number <= boundary.season_number))
    .sort((a, b) => a.season_number - b.season_number);
  // Prefer following the viewer's place. Only offer an earlier gap when
  // there is no later released episode. Never infer watches from a finale.
  for (const earlier of [false, true]) {
    if (earlier && !runs.length) break;
    for (const season of seasons) {
      const number = season.season_number;
      if (earlier ? number > last : number < last) continue;
      const cursor = number === item.season_number ? item.episode_number ?? 0 : 0;
      const from = earlier ? 1 : cursor + 1;
      const end = boundary?.season_number === number ? boundary.episode_number : season.episode_count;
      const to = earlier && number === last ? Math.min(end, cursor - 1) : end;
      const watched = runs.filter(([s]) => s === number);
      if (from > to || watched.some(([, start, stop]) => start <= from && stop >= to)) continue;
      const episodes = await seasonEpisodes(item.id, number);
      const next = episodes.filter(ep => ep.episode_number >= from && ep.episode_number <= to &&
        !watched.some(([, start, stop]) => ep.episode_number >= start && ep.episode_number <= stop) &&
        hasAired(ep, number, latest, today)).sort((a, b) => a.episode_number - b.episode_number)[0];
      if (next) return { ...next, season_number: number, show, earlier };
    }
  }
  return null;
}
