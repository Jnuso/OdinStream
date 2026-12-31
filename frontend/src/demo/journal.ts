import type { LibraryItem, Play } from "../data/tracking";
import { DEMO_STORAGE } from "../data/demoMode";
import { catalog, episodes, type Sample } from "./catalog";

type Flag = { queue?: string; favorite?: string; hidden?: boolean; rating?: number; rated?: string };
type Event = Play & { before?: Pick<Flag, "queue" | "hidden"> };
export type Journal = { events: Event[]; flags: Record<number, Flag>; people: number[] };
type Log = Pick<Play, "id"> & Partial<Pick<Play, "season_number" | "episode_number" | "rating" | "note" | "watched_at">>;

export function lookup(id: number) {
  const title = catalog.find(t => t.id === id);
  if (!title) throw new Error("This title isn’t part of the sample catalog.");
  return title;
}
export const activity = (row: Play) => row.watched_at ?? row.logged_at;
export const average = (values: number[]) => values.length ?
  Math.round(values.reduce((sum, n) => sum + n, 0) / values.length * 10) / 10 : null;

export function log(state: Journal, title: Sample, body: Log, now: string) {
  const existing = state.events.find(item => item.id === body.id);
  if (existing) return existing;
  const ep = body.season_number == null ? null
    : episodes(title, body.season_number).find(e => e.episode_number === body.episode_number);
  if (title.media_type === "tv" && !ep) throw new Error("Choose an episode from the sample catalog.");
  const flag = state.flags[title.id] ??= {};
  const event: Event = {
    id: body.id, media_type: title.media_type, tmdb_id: title.id, name: title.name, poster_path: title.poster_path,
    release_date: title.release_date, backdrop_path: title.backdrop_path, season_number: body.season_number ?? null,
    episode_number: body.episode_number ?? null, episode_name: ep?.name ?? null, still_path: ep?.still_path ?? null,
    minutes: ep?.runtime ?? title.runtime, watched_at: body.watched_at === undefined ? now : body.watched_at,
    logged_at: now, rating: body.rating ?? null, note: body.note ?? null,
    before: { queue: flag.queue, hidden: flag.hidden },
  };
  delete flag.queue;
  delete flag.hidden;
  state.events.push(event);
  return event;
}

export function remove(state: Journal, ids: string[], undo: boolean) {
  const first = state.events.findIndex(e => ids.includes(e.id));
  if (first < 0) return;
  const { tmdb_id, before } = state.events[first];
  const superseded = state.events.slice(first + 1).some(e => e.tmdb_id === tmdb_id && !ids.includes(e.id));
  const flag = state.flags[tmdb_id];
  if (undo && !superseded && !flag?.queue && !flag?.hidden && before) Object.assign(flag, before);
  state.events = state.events.filter(e => !ids.includes(e.id));
}

export function initialJournal(now = new Date()): Journal {
  const state: Journal = { events: [], flags: {}, people: [] };
  const ago = (hours: number) => new Date(now.getTime() - hours * 3600000).toISOString();
  const play = (i: number, hours: number, rating?: number, episode?: number, note?: string) => {
    log(state, catalog[i], { id: `sample-${state.events.length}`, rating, episode_number: episode, note,
      season_number: episode ? 1 : null }, ago(hours));
  };
  play(18, 2280, 8.5);
  play(20, 1500, 6.5);
  play(16, 870, 7.8);
  play(3, 584, 8);
  play(7, 411, 7, 1);
  play(6, 350, 8, 1);
  play(9, 294, 8.5, 1);
  play(6, 246, 7.5, 2);
  play(7, 156, 8, 2);
  play(6, 120, undefined, 3);
  play(6, 72, 9, 4, "The elevator number changes halfway through the scene.");
  play(9, 49, 8.7, 2);
  play(18, 26, 9.2, undefined, "The lunar landscapes were worth a second look.");
  play(7, 5, 7.8, 3);
  play(6, 0.25, 8.6, 5);
  for (const i of [4, 27, 30, 25]) state.flags[catalog[i].id] = { queue: ago(2 + i) };
  for (const i of [18, 6, 3]) state.flags[catalog[i].id].favorite = ago(i);
  return state;
}

export function readJournal(): Journal {
  try {
    const data = JSON.parse(sessionStorage.getItem(DEMO_STORAGE) ?? "null");
    if (data && Array.isArray(data.events) && Array.isArray(data.people) && data.flags &&
        data.events.every((e: Play) => e && catalog.some(t => t.id === e.tmdb_id))) return data;
  } catch { /* A private tab may have storage disabled. */ }
  return initialJournal();
}

export function timeline(state: Journal): Play[] {
  const seen = new Set<string>();
  return [...state.events].sort((a, b) => activity(a).localeCompare(activity(b))).map(event => {
    const key = `${event.tmdb_id}/${event.season_number}/${event.episode_number}`;
    const rewatch = seen.has(key);
    seen.add(key);
    return { ...event, rewatch };
  }).reverse();
}

export function collection(state: Journal): LibraryItem[] {
  const plays = timeline(state);
  const result: LibraryItem[] = [];
  for (const title of catalog) {
    const flag = state.flags[title.id] ?? {};
    const events = plays.filter(e => e.tmdb_id === title.id);
    const latest = events[0];
    if (!latest && !flag.favorite && !flag.queue && !flag.rating) continue;
    const tv = title.media_type === "tv";
    const rated = events.find(row => row.rating != null);
    const marks = new Map<number, Set<number>>();
    const scores = new Map<string, number>();
    const runs: NonNullable<LibraryItem["episode_runs"]> = [];
    for (const row of events) {
      if (!row.season_number || !row.episode_number) continue;
      const ref = `${row.season_number}:${row.episode_number}`;
      if (row.rating != null && !scores.has(ref)) scores.set(ref, row.rating);
      if (!marks.has(row.season_number)) marks.set(row.season_number, new Set());
      marks.get(row.season_number)!.add(row.episode_number);
    }
    for (const [season, numbers] of marks) {
      for (const n of [...numbers].sort((a, b) => a - b)) {
        const prev = runs.at(-1);
        if (prev && prev[0] === season && prev[2] + 1 === n) prev[2] = n;
        else runs.push([season, n, n]);
      }
    }
    const score = average([...scores.values()]);
    const last = latest ? activity(latest) : null;
    result.push({ ...title, entry_id: latest || flag.queue ? String(title.id) : null,
      status: latest ? tv ? flag.hidden ? "paused" : "watching" : "watched" : flag.queue ? "watchlist" : null,
      queued_at: flag.queue ?? null, favorite_at: flag.favorite ?? null, updated_at: last ?? flag.queue ?? null,
      plays: events.length, last_id: latest?.id ?? null, last_activity: last, last_watched_at: latest?.watched_at ?? null,
      season_number: latest?.season_number ?? null, episode_number: latest?.episode_number ?? null,
      season_watched: marks.get(latest?.season_number ?? 0)?.size ?? 0, episode_runs: runs,
      caught_up: tv && title.seasons.every(season => marks.get(season.season_number)?.size === season.episode_count),
      rating: tv ? flag.rating ?? score : rated?.rating ?? null,
      rating_source: flag.rating ? "show" : rated ? "private" : null, rated_at: flag.rated ?? rated?.logged_at ?? null,
      rating_id: rated?.id ?? null, episode_average: score, rated_episodes: scores.size, needs_metadata: false,
    });
  }
  return result.sort((a, b) => (b.last_activity ?? "").localeCompare(a.last_activity ?? ""));
}
