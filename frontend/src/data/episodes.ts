import { cachedCatalog, seasonPath, titleDetailsPath } from "./catalogCache";
import type { Details } from "../pages/useTitlePageData";
import type { LibraryItem, EpisodeRef } from "./tracking";

export type Episode = {
  episode_number: number; name: string | null; air_date?: string | null; runtime?: number | null;
  overview?: string; still_path?: string | null; directors?: { id: number; name: string; profile_path: string | null }[];
};
export type NextEpisode = Episode & EpisodeRef & { show: Details };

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
  if (latest?.season_number && item.season_number &&
      (!show.next_episode_air_date || show.next_episode_air_date > today) &&
      (last > latest.season_number ||
       last === latest.season_number && (item.episode_number || 0) >= latest.episode_number)) return null;
  const candidates = show.seasons.filter(season => season.season_number >= last && season.episode_count > 0)
    .sort((a, b) => a.season_number - b.season_number);
  for (const season of candidates) {
    const number = season.season_number;
    const after = item.season_number === number ? item.episode_number ?? 0 : 0;
    const episodes = await seasonEpisodes(item.id, number);
    const next = episodes.filter(episode => episode.episode_number > after)
      .sort((a, b) => a.episode_number - b.episode_number)[0];
    if (!next) continue;
    if (!hasAired(next, number, latest, today)) return null;
    return { ...next, season_number: number, show };
  }
  return null;
}
