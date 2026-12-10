import { expect, it } from "vitest";
import { readTrakt } from "../src/data/trakt";

it("accepts movie history and watchlist rows while respecting TMDB identity", async () => {
  const history = new File(["\uFEFFwatched_at,Type,Title,Year,TMDB ID,season_number\n",
    '2026-09-08T19:05:00Z,movie,"A Name, With a Comma",2000,11,\n',
    '2026-09-09T19:05:00Z,movie,"A Name, With a Comma",2000,11,\n',
    "2026-09-09T19:05:00Z,episode,Tracked TV,2022,11,1\n",
    "2026-09-09T19:05:00Z,movie,Needs matching,2002,,\n",
  ], "trakt-history.csv");
  const watchlist = new File(["type,title,year,tmdb_id\n",
    'movie,"A Name, With a Comma",2000,11\n',
    'movie,"A Name, With a Comma",2000,12\n',
    "show,Some TV,2024,13\n",
  ], "trakt-watchlist.csv");
  const result = await readTrakt(history, watchlist);
  expect(result).toEqual({ otherRows: 1, tv: [{ title: "Some TV", row: { tmdb_id: 13 } }], movies: [
    { name: "A Name, With a Comma", year: "2000", tmdbId: 11, status: "watched" },
    { name: "Needs matching", year: "2002", tmdbId: undefined, status: "watched" },
    { name: "A Name, With a Comma", year: "2000", tmdbId: 12, status: "watchlist" },
  ] });
});

it("rejects malformed exports and counts all rows toward the import limit", async () => {
  await expect(readTrakt(new File(["title,year\nFilm,2000\n"], "invalid.csv"))).rejects.toThrow("Type and Title");
  await expect(readTrakt(new File(['type,title,year\nmovie,"Film,2000'], "malformed.csv"))).rejects.toThrow("invalid CSV row");
  await expect(readTrakt(new File(["type,title,year\n", "episode,TV,2020\n".repeat(3001)], "large.csv"))).rejects.toThrow("3,000");
});
