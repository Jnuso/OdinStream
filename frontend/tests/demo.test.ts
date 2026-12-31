// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EpisodeBatch, LibraryItem, Play } from "../src/data/tracking";
import type { Statistics } from "../src/data/statistics";
import type { RecommendationPage } from "../src/data/social";
import { DEMO_STORAGE, DEMO_TOKEN, DEMO_URL, demoLocation } from "../src/data/demoMode";

const movie = { media_type: "movie", tmdb_id: 8001 };
const watch = { ...movie, id: "one" };
const batch: EpisodeBatch = { tmdb_id: 8007, season_number: 1, episodes: [
  { id: "six", episode_number: 6 }, { id: "eight", episode_number: 8 },
] };
const request = (method: string, body?: unknown) => ({ method, body: JSON.stringify(body) });
const fetchSpy = vi.fn();

async function client() {
  vi.resetModules();
  const { api } = await import("../src/data/api");
  const get = <T,>(path: string, options?: RequestInit) => api<T>("/api/me/" + path, DEMO_TOKEN, options);
  const collection = () => get<{ items: LibraryItem[] }>("collection").then(data => data.items);
  const history = () => get<{ items: Play[] }>("watches?limit=100").then(data => data.items);
  const stats = () => get<Statistics>("statistics?period=all");
  return { get, collection, history, stats, api };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSpy);
  window.history.replaceState(null, "", DEMO_URL);
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("never initializes real auth, forwards a marker over HTTP or sends unsupported demo actions", async () => {
  expect(demoLocation("?demo=1", "#/library")).toBe(true);
  expect(demoLocation("?demo=1&code=auth", "")).toBe(false);
  expect(demoLocation("?demo=1", "#access_token=auth")).toBe(false);
  const { api, get } = await client();
  expect((await import("../src/data/auth")).supabase).toBeNull();
  await expect(get("account", { method: "DELETE" })).rejects.toThrow();
  await expect(api("/api/me/collection", "different")).rejects.toThrow();
  window.history.replaceState(null, "", "/#/home");
  await expect((await client()).get("collection")).rejects.toThrow();
});

it("keeps private scores and notes through reload and repeat undo, with matching library and statistics", async () => {
  const first = await client();
  const before = await first.stats();
  await first.get("watches", request("POST", watch));
  await first.get("watches/one", request("PATCH", { rating: 8.3, note: "Keep this note." }));
  await first.get("watchlist/movie/8001", request("PUT"));
  const other = { ...watch, id: "two" };
  await first.get("watches", request("POST", other));
  await first.get("watches", request("POST", other));
  expect((await first.stats()).rewatches).toBe(before.rewatches + 1);
  await first.get("watches/two?undo=true", request("DELETE"));
  const reloaded = await client();
  const entries = (await reloaded.history()).filter(e => e.tmdb_id === movie.tmdb_id);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ id: "one", note: "Keep this note.", rating: 8.3, rewatch: false });
  expect((await reloaded.collection()).find(i => i.id === 8001)).toMatchObject({
    plays: 1, rating: 8.3, queued_at: expect.any(String),
  });
  expect(await reloaded.stats()).toMatchObject({ movies: before.movies + 1, rewatches: before.rewatches,
    minutes: before.minutes + 94, rated: before.rated + 1 });
  expect(localStorage.length).toBe(0);
  sessionStorage.removeItem(DEMO_STORAGE);
  expect((await (await client()).history()).some(row => row.id === "one")).toBe(false);
});

it("hides, returns and restores a show, including gaps, a batch rollback and a failed batch", async () => {
  const { get, collection, stats } = await client();
  const show = async () => (await collection()).find(i => i.id === 8007)!;
  const before = await stats();
  await get("saved-titles/8007", request("PATCH", { status: "paused" }));
  expect((await show()).status).toBe("paused");
  await expect(get("watches/batch", request("POST", { ...batch, episodes: [
    batch.episodes[0], { id: "invalid", episode_number: 101 },
  ] }))).rejects.toThrow();
  expect((await show()).plays).toBe(5);
  await get("watches/batch", request("POST", batch));
  expect(await show()).toMatchObject({ status: "watching", plays: 7, episode_number: 8, episode_runs: [[1,1,6],[1,8,8]] });
  expect((await stats()).episodes).toBe(before.episodes + 2);
  await get("watches/batch/undo", request("POST", batch));
  expect(await show()).toMatchObject({ status: "paused", plays: 5, episode_number: 5 });
  expect((await stats()).episodes).toBe(before.episodes);
});

it("uses actual sample ratings for reasons and filters all recommendation pages to selected services", async () => {
  const { get, collection, api } = await client();
  const picks = await get<RecommendationPage>("recommendations?limit=16");
  expect(picks.items?.find(t => t.name === "Signal North")).toMatchObject({ reason_type: "high_rating", reason: "Atlas" });
  const atlas = (await collection()).find(i => i.name === "Atlas")!;
  await get("watches/" + atlas.rating_id, request("PATCH", { rating: 2 }));
  const filtered = await get<RecommendationPage>("recommendations?view=home&page=6&streaming_only=true");
  expect(filtered.items?.length).toBeGreaterThan(1);
  expect(filtered.items?.some(t => t.reason === "Atlas")).toBe(false);
  expect(filtered.items?.every(t => t.subscription_providers?.every(p => ["Max","Netflix","Apple TV+"].includes(p)))).toBe(true);
  expect(await api("/api/catalog/search?query=signal")).toMatchObject({ items: [{ name: "Signal North" }] });
  expect(await api("/api/catalog/people/search?role=director&query=Tara")).toMatchObject({ items: [{ name: "Tara Lin" }] });
  expect(await api("/api/catalog/people/search?role=acting&query=Tara")).toMatchObject({ items: [] });
});
