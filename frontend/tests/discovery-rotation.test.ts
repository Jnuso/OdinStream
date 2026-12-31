import { afterEach, expect, it, vi } from "vitest";
import { createDiscovery, shelvesFor } from "../src/data/discovery";
import { api } from "../src/data/api";
import type { RecommendationPage, TitleSummary } from "../src/data/social";

vi.mock("../src/data/api", () => ({ api: vi.fn(async () => ({ basis: "personal", items: [] })) }));

const title = (id: number): TitleSummary => ({ id, media_type: "movie", name: `Title ${id}`, overview: "",
  release_date: null, poster_path: null, popularity: 100 - id, tmdb_vote_average: 8 });
const page: RecommendationPage = { basis: "personal", rows: [{ genre: "Drama", genre_id: 18, personal: true,
  media_type: "movie", items: Array.from({ length: 48 }, (_, i) => title(i + 1)) }] };
const ranked: RecommendationPage = { basis: "personal", items: [
  { ...title(4), reason_type: "high_rating", reason: "Signal North" },
  { ...title(2), media_type: "tv", reason_type: "genre", reason: "Drama" },
] };
const ids = (items: TitleSummary[]) => items.map(t => t.id);
const visible = (shelves: ReturnType<typeof shelvesFor>) => [...shelves.main.slice(0, 8), ...shelves.gems.slice(0, 8)];

afterEach(() => vi.clearAllMocks());

it("allows a previous pick back after one refresh and avoids repeats when alternatives exist", () => {
  const source = createDiscovery("viewer");
  const first = shelvesFor("movie", page, ranked);
  expect(first.main[0].why).toBe("You rated Signal North highly.");
  source.randomize([first], false);
  const second = shelvesFor("movie", page, ranked, undefined, source.rotation);
  const before = new Set(ids(visible(first)));
  expect(visible(second).some(item => before.has(item.id))).toBe(false);
  expect(second).toEqual(shelvesFor("movie", page, ranked, undefined, source.rotation));
  expect(ids(second.all)).toHaveLength(48);
  expect(new Set(ids([...second.main, ...second.gems])).size).toBe(48);
  expect(second.all.find(item => item.id === 4)?.why).toBe(first.main[0].why);
  source.randomize([second], false);
  expect(source.rotation?.recent.has("movie:4")).toBe(false);
  expect(shelvesFor("movie", undefined, ranked, undefined, source.rotation).main[0].id).toBe(4);
  expect(shelvesFor("tv", page, ranked, undefined, source.rotation).all[0].why).toContain("drama");
});

it("varies nearby choices by seed and keeps the clicked shelf stable while more results arrive", () => {
  const rotation = { seed: 83, streaming: false, recent: new Set<string>() };
  const initial = shelvesFor("movie", page, undefined, undefined, rotation);
  const other = shelvesFor("movie", page, undefined, undefined, { ...rotation, seed: 1821 });
  expect(ids(initial.main)).not.toEqual(ids(other.main));
  const late = shelvesFor("movie", page, { ...ranked, items: [{ ...title(49), reason: null }] }, initial, rotation);
  expect(late.main.slice(0, initial.main.length)).toEqual(initial.main);
  expect(late.gems.slice(0, initial.gems.length)).toEqual(initial.gems);
  expect(late.all.at(-1)?.id).toBe(49);
});

it("keeps both requests filtered, reuses ranked results, and refreshes them after a taste change", async () => {
  const source = createDiscovery("viewer");
  await source.picks(true, true).load();
  const next = source.randomize([], true);
  expect(next).toBeGreaterThan(1);
  await source.picks(true).load();
  await source.picks(true, true).load();
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenCalledWith("/api/me/recommendations?limit=16&streaming_only=true", "viewer");
  expect(api).toHaveBeenCalledWith(`/api/me/recommendations?view=home&streaming_only=true&page=${next}`, "viewer");
  source.invalidate();
  await source.picks(true, true).load();
  expect(api).toHaveBeenCalledTimes(3);
  for (let i = 0; i < 20; i++) {
    const previous = source.page;
    expect(source.randomize([], true)).not.toBe(previous);
  }
});
