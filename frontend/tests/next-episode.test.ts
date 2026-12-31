// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { clearCatalogCache } from "../src/data/catalogCache";
import { nextEpisode } from "../src/data/episodes";
import type { LibraryItem } from "../src/data/tracking";

afterEach(() => { clearCatalogCache(); vi.unstubAllGlobals(); });

function series(season = 2, episode = 3, nextDate?: string) {
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    requests.push(path);
    if (path.endsWith("/tv/7")) return Response.json({
      seasons: [0, 1, 2, 3].map(season_number => ({ season_number, episode_count: 3 })),
      last_episode_to_air: { season_number: season, episode_number: episode },
      next_episode_air_date: nextDate,
    });
    const s = Number(path.split("/").pop());
    return Response.json({ episodes: [3, 1, 2].map(n => ({
      name: `Episode ${n}`, episode_number: n, air_date: s === 3 ? "2030-01-01" : null,
    })) });
  }));
  return requests;
}

function row(season: number, number: number, runs: LibraryItem["episode_runs"], caught_up = false) {
  return { id: 7, season_number: season, episode_number: number, episode_runs: runs, caught_up } as LibraryItem;
}

it("advances from the last regular episode before filling a gap", async () => {
  series();
  expect(await nextEpisode(row(1, 2, [[1, 2, 2]]))).toMatchObject({ season_number: 1, episode_number: 3, earlier: false });
  expect(await nextEpisode(row(1, 2, [[1, 2, 3], [2, 1, 1]]))).toMatchObject({ season_number: 2, episode_number: 2 });
});

it("offers a missed episode after a finale, ignoring specials and completed seasons", async () => {
  const calls = series();
  expect(await nextEpisode(row(2, 3, [[1, 1, 1], [1, 3, 3], [2, 1, 3]])))
    .toMatchObject({ season_number: 1, episode_number: 2, earlier: true });
  expect(calls).toEqual(["/api/catalog/tv/7", "/api/catalog/tv/7/seasons/1"]);
});

it("does not undo completion when a viewer replays an earlier episode", async () => {
  const calls = series();
  expect(await nextEpisode(row(1, 2, [[1, 1, 3], [2, 1, 3]]))).toBeNull();
  expect(calls).toHaveLength(1);
});

it("checks a new season on release day without offering future episodes", async () => {
  series(2, 3, "2030-01-01");
  const watched = row(2, 3, [[1, 1, 3], [2, 1, 3]]);
  expect(await nextEpisode(watched, "2029-12-31")).toBeNull();
  expect(await nextEpisode(watched, "2030-01-01")).toMatchObject({ season_number: 3, episode_number: 1 });
});

it("skips fresh, verified completions without a network request", async () => {
  const calls = series(1, 3);
  expect(await nextEpisode(row(1, 3, [[1, 1, 3]], true))).toBeNull();
  expect(calls).toEqual([]);
});
