import { ApiError } from "../data/api";
import { DEMO_STORAGE } from "../data/demoMode";
import type { EpisodeBatch, Play, WatchChanges } from "../data/tracking";
import type { Period } from "../data/statistics";
import { catalog, episodes, filmography, onServices, people, preferences } from "./catalog";
import { collection, log, lookup, readJournal, remove, timeline, type Journal } from "./journal";
import { suggestions } from "./suggestions";
import { sampleStatistics } from "./statistics";

function page<T>(items: T[], params: URLSearchParams) {
  const offset = Number(params.get("offset")) || 0;
  const end = offset + (Number(params.get("limit")) || 30);
  return { items: items.slice(offset, end), next_offset: end < items.length ? end : null };
}

function history(state: Journal, params: URLSearchParams) {
  const query = params.get("q")?.toLowerCase();
  const items = timeline(state).filter(row =>
    (!params.has("media_type") || row.media_type === params.get("media_type")) &&
    (!params.has("tmdb_id") || row.tmdb_id === Number(params.get("tmdb_id"))) &&
    (!params.has("rated") || (row.rating != null) === (params.get("rated") === "true")) &&
    (!query || [row.name, row.episode_name].some(s => s?.toLowerCase().includes(query))));
  switch (params.get("sort")) {
    case "oldest": items.reverse(); break;
    case "rating": items.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0)); break;
    case "name": items.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "")); break;
  }
  return page(items, params);
}

function search(path: string, params: URLSearchParams) {
  const query = (params.get("query") ?? "").trim().toLowerCase();
  const role = params.get("role");
  const acting = role !== "director";
  const items = path.includes("/people/") ? people.filter(person => person.name.toLowerCase().includes(query)
    && (!role || (person.known_for_department === "Acting") === acting))
    .map(person => ({ ...person, known_for: filmography(person.id, person.known_for_department === "Acting")
      .slice(0, 3).map(t => t.name) }))
    : catalog.filter(title => title.name.toLowerCase().includes(query) &&
      (!params.has("media_type") || title.media_type === params.get("media_type")) &&
      (!path.startsWith("/api/me/") || onServices(title)));
  return { items, page: 1, total_pages: 1, total_results: items.length };
}

function read(state: Journal, path: string, params: URLSearchParams) {
  if (path === "/api/me/preferences") return preferences;
  if (path === "/api/me/recommendations") return suggestions(state, params);
  if (path === "/api/catalog/trending") return { items: catalog.slice(0, 16) };
  if (path.endsWith("/search")) return search(path, params);
  if (path === "/api/me/watches") return history(state, params);
  if (path === "/api/me/collection") return page(collection(state).filter(item =>
    (!params.has("tmdb_id") || item.id === Number(params.get("tmdb_id"))) &&
    (!params.has("media_type") || item.media_type === params.get("media_type"))), params);
  if (path === "/api/me/statistics") return sampleStatistics(state, (params.get("period") ?? "month") as Period);
  if (path.endsWith("/posts")) return { items: [] };
  const [, , scope, kind, id, part, season] = path.split("/");
  if (scope === "me" && kind === "saved-titles" && part === "episodes") {
    return { items: state.events.filter(e => e.tmdb_id === Number(id)) };
  }
  if (scope === "me" && kind === "favorite-people") return { favorited: state.people.includes(Number(id)) };
  if (scope === "catalog" && kind === "people") {
    const person = people.find(p => p.id === Number(id));
    if (!person) throw new ApiError("This person isn’t in the sample catalog.", "not_found", 404);
    if (part === "credits") return { items: filmography(person.id, !params.has("role") || params.get("role") === "acting") };
    return { ...person, biography: null, birthday: null, deathday: null, place_of_birth: null };
  }
  if (scope === "catalog" && (kind === "movie" || kind === "tv")) {
    const title = lookup(Number(id));
    if (part === "seasons") return { episodes: episodes(title, Number(season)) };
    if (part === "availability") return title.availability;
    return title;
  }
  throw new ApiError("This feature is unavailable in the demo.", "demo_only", 404);
}

function write(state: Journal, path: string, params: URLSearchParams, method: string, options: RequestInit) {
  const [, , , resource, id, part] = path.split("/");
  const body = JSON.parse(typeof options.body === "string" ? options.body : "{}");
  const now = new Date().toISOString();
  if (resource === "watches") {
    if (id === "batch") {
      const batch: EpisodeBatch = body;
      if (part === "undo") {
        const ids = batch.episodes.map(e => e.id);
        if (state.events.some(e => ids.includes(e.id) && (e.rating != null || e.note))) {
          throw new ApiError("These watches changed. Edit them in your history.", "watch_changed", 409);
        }
        return remove(state, ids, true);
      }
      const title = lookup(batch.tmdb_id);
      return { items: batch.episodes.map(row => log(state, title, { ...row, watched_at: batch.watched_at,
        season_number: batch.season_number }, now)) };
    }
    if (!id && method === "POST") return log(state, lookup(body.tmdb_id), body as Play, now);
    if (method === "DELETE") return remove(state, [id], params.get("undo") === "true");
    const row = state.events.find(event => event.id === id);
    if (!row) throw new ApiError("This watch could not be found.", "watch_not_found", 404);
    const changes: WatchChanges = body;
    if ("rating" in changes) row.rating = changes.rating ?? null;
    if ("note" in changes) row.note = changes.note ?? null;
    if ("watched_at" in changes) row.watched_at = changes.watched_at ?? null;
    return row;
  }
  if (resource === "favorite-people") {
    state.people = state.people.filter(n => n !== Number(id));
    if (method === "PUT") state.people.push(Number(id));
    return;
  }
  const title = lookup(Number(part ?? id));
  const flags = state.flags[title.id] ??= {};
  const stamp = method === "DELETE" ? undefined : now;
  switch (resource) {
    case "favorite-titles": flags.favorite = stamp; break;
    case "watchlist": flags.queue = stamp; break;
    case "saved-titles": flags.hidden = body.status === "paused"; break;
    case "show-ratings": flags.rating = body.rating; flags.rated = stamp; break;
    default: throw new ApiError("This action is unavailable in the demo.", "demo_only", 404);
  }
}

let journal: Journal | undefined;
export function demoRequest(request: string, options: RequestInit = {}) {
  const { pathname, searchParams } = new URL(request, "https://demo.invalid");
  const method = options.method ?? "GET";
  const state = journal ??= readJournal();
  if (method === "GET") return read(state, pathname, searchParams);
  if (!pathname.startsWith("/api/me/")) throw new ApiError("Unsupported demo action.");
  // Commit only once a whole action has succeeded, including a batch of episodes.
  const next = structuredClone(state);
  const result = write(next, pathname, searchParams, method, options);
  journal = next;
  try { sessionStorage.setItem(DEMO_STORAGE, JSON.stringify(next)); } catch { /* In-memory fallback. */ }
  return result;
}
