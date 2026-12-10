import Papa from "papaparse";
import { MAX_IMPORT_CSV_BYTES, MAX_IMPORT_ROWS, type MovieStatus, type SourceMovie } from "./letterboxd";

export type TraktTvRow = { tmdb_id: number; season_number?: number; episode_number?: number; episode_tmdb_id?: number; watched_at?: string };
export type TraktTvPreview = { title: string; row: TraktTvRow };

function integer(value: string | undefined, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const text = value?.trim() ?? "";
  const number = /^\d+$/.test(text) ? Number(text) : NaN;
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : undefined;
}

export async function readTrakt(history?: File, watchlist?: File): Promise<{ movies: SourceMovie[]; tv: TraktTvPreview[]; otherRows: number }> {
  const movies: SourceMovie[] = [];
  const episodes = new Map<string, TraktTvPreview>();
  const shows = new Map<number, TraktTvPreview>();
  const knownIds = new Set<number>();
  const knownTitles = new Set<string>();
  let rowsRead = 0;
  let otherRows = 0;
  const files = [[history, "watched"], [watchlist, "watchlist"]] as const satisfies ReadonlyArray<readonly [File | undefined, MovieStatus]>;

  for (const [file, status] of files) {
    if (!file) continue;
    if (file.size > MAX_IMPORT_CSV_BYTES) throw new Error(`${file.name} is larger than 4 MB.`);
    const { data, errors } = Papa.parse<string[]>(await file.text(), {
      delimiter: ",", skipEmptyLines: "greedy", preview: MAX_IMPORT_ROWS + 2,
    });
    const [header, ...rows] = data;
    const columns = header?.map(value => value.trim().toLowerCase().replace(/\s+/g, "_")) ?? [];
    const typeIndex = columns.indexOf("type");
    const titleIndex = columns.indexOf("title");
    const yearIndex = columns.indexOf("year");
    const tmdbIndex = columns.indexOf("tmdb_id");
    const seasonIndex = columns.indexOf("season_number");
    const episodeIndex = columns.indexOf("episode_number");
    const episodeIdIndex = columns.indexOf("episode_tmdb_id");
    const dateIndex = columns.indexOf("watched_at");
    if (typeIndex < 0 || titleIndex < 0 || (yearIndex < 0 && tmdbIndex < 0) || new Set(columns).size !== columns.length) {
      throw new Error(`${file.name} must have Type and Title columns plus a Year or TMDB ID column.`);
    }
    rowsRead += rows.length;
    if (rowsRead > MAX_IMPORT_ROWS) throw new Error(`Import up to ${MAX_IMPORT_ROWS.toLocaleString()} rows at a time.`);
    if (errors.length || rows.some(row => row.length !== columns.length)) {
      throw new Error(`${file.name} contains an invalid CSV row. Try exporting it again.`);
    }

    for (const row of rows) {
      const type = row[typeIndex].trim().toLowerCase();
      const tmdbId = integer(row[tmdbIndex]);
      const name = row[titleIndex].trim();
      if (type !== "movie") {
        if ((type === "show" || type === "tv") && status === "watchlist" && tmdbId) {
          shows.set(tmdbId, { title: name, row: { tmdb_id: tmdbId } });
          continue;
        }
        const season = integer(row[seasonIndex], 0, 2147483647);
        const episode = integer(row[episodeIndex], 1, 2147483647);
        if (type === "episode" && status === "watched" && tmdbId && season !== undefined && episode !== undefined) {
          const rawDate = row[dateIndex]?.trim() ?? "";
          const date = /^(19\d{2}|20\d{2}|2100)-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(rawDate) ? Date.parse(rawDate) : NaN;
          const watchedAt = Number.isFinite(date) ? new Date(date).toISOString() : undefined;
          const key = `${tmdbId}:${season}:${episode}`;
          const previous = episodes.get(key);
          if (!previous || (watchedAt ?? "") > (previous.row.watched_at ?? "")) episodes.set(key, {
            title: name,
            row: {
              tmdb_id: tmdbId, season_number: season, episode_number: episode,
              episode_tmdb_id: integer(row[episodeIdIndex]), watched_at: watchedAt,
            },
          });
          continue;
        }
        otherRows++;
        continue;
      }
      const year = row[yearIndex]?.trim() ?? "";
      const key = JSON.stringify([name.normalize("NFC").toLowerCase(), year]);
      // History is read first. Keep separate TMDB IDs for films sharing a name and year.
      if (tmdbId ? knownIds.has(tmdbId) : knownTitles.has(key)) continue;
      if (tmdbId) knownIds.add(tmdbId);
      if (name) knownTitles.add(key);
      movies.push({ name, year, status, tmdbId });
    }
  }
  const tv = [...episodes.values(), ...shows.values()];
  if (!movies.length && !tv.length) throw new Error("There are no supported titles or episodes in the selected Trakt files.");
  return { movies, tv, otherRows };
}
