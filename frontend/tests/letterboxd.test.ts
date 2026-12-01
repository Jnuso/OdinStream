import { readFileSync } from "node:fs";
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { afterEach, expect, it, vi } from "vitest";
import { MAX_IMPORT_ROWS, readLetterboxd, skippedMoviesCsv } from "../src/data/letterboxd";
import { createImportRequester } from "../src/data/libraryImport";

const zipFixture = readFileSync(new URL("./fixtures/letterboxd.zip", import.meta.url));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("extracts only the library files and preserves commas, quotes, accents and watched precedence", async () => {
  expect(await readLetterboxd([new File([zipFixture], "letterboxd.zip")])).toEqual([
    { name: 'Amélie, with "Quotes"', year: "2001", status: "watched" },
    { name: "The Gift", year: "2000", status: "watched" },
    { name: "Unknown Film", year: "1920", status: "watchlist" },
  ]);
});

it("accepts an individual CSV and supports an empty companion file", async () => {
  const files = [new File([], "watched.csv"), new File(["\uFEFFName,Year\nAmélie,2001\n"], "watchlist.csv")];
  expect(await readLetterboxd(files)).toEqual([{ name: "Amélie", year: "2001", status: "watchlist" }]);
});

it("rejects empty, unrelated, incorrect, malformed and oversized files", async () => {
  await expect(readLetterboxd([new File(["Name,Year\n"], "watched.csv")])).rejects.toThrow("no films");
  await expect(readLetterboxd([new File(["Name,Year\n"], "ratings.csv")])).rejects.toThrow("Choose a Letterboxd ZIP");
  await expect(readLetterboxd([new File(["Title,Year\nFilm,2001"], "watched.csv")])).rejects.toThrow("Name and Year");
  await expect(readLetterboxd([new File(['Name,Year\n"Film,2001'], "watched.csv")])).rejects.toThrow("invalid CSV row");
  await expect(readLetterboxd([new File([new Uint8Array(4 * 1024 * 1024 + 1)], "watchlist.csv")])).rejects.toThrow("4 MB");
  await expect(readLetterboxd([new File([new Uint8Array(20 * 1024 * 1024 + 1)], "letterboxd.zip")])).rejects.toThrow("20 MB");
  await expect(readLetterboxd([new File([new Uint8Array(100)], "broken.zip")])).rejects.toThrow();
});

it("counts rows before deduplicating and accepts exactly the import cap across both files", async () => {
  const watchlist = new File(["Name,Year\nAnother film,2000\n"], "watchlist.csv");
  const header = "Name,Year\n";
  const watched = "Amélie,2001\n".repeat(MAX_IMPORT_ROWS - 1);
  await expect(readLetterboxd([new File([header, watched], "watched.csv"), watchlist])).resolves.toHaveLength(2);
  await expect(readLetterboxd([new File([header, watched, "Film,2000\n"], "watched.csv"), watchlist])).rejects.toThrow("Split larger exports");
});

it("rejects a CSV that exceeds the extraction cap even when its ZIP fits", async () => {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await writer.add("watched.csv", new TextReader("A".repeat(4 * 1024 * 1024 + 1)));
  const file = new File([await writer.close()], "letterboxd.zip");
  expect(file.size).toBeLessThan(20000);
  await expect(readLetterboxd([file])).rejects.toThrow("4 MB");
});

it("escapes spreadsheet formulas and quotes in the skipped-film report", () => {
  const csv = skippedMoviesCsv([{ name: '=HYPERLINK("x")', year: "2001", status: "watched", reason: "No match found" }]);
  expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  expect(csv).toContain("Name,Year,Status,Reason");
});

it("backs off using Retry-After and keeps match and commit in the same pacing window", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { "Retry-After": "3" } }))
    .mockResolvedValueOnce(Response.json({ results: [] }))
    .mockResolvedValueOnce(Response.json({ inserted: 1, skipped: 0, unavailable: [] }));
  vi.stubGlobal("fetch", fetchMock);
  const request = createImportRequester();
  const signal = new AbortController().signal;
  const onWait = vi.fn();
  const preview = request("match", [{ name: "Amélie", year: 2001, status: "watched" }], () => "token", signal, onWait);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(onWait).toHaveBeenCalledWith(3);
  await vi.advanceTimersByTimeAsync(2250);
  await expect(preview).resolves.toEqual({ results: [] });
  expect(fetchMock).toHaveBeenCalledTimes(2);

  const save = request("commit", [{ media_type: "movie", tmdb_id: 194, status: "watched" }], () => "token", signal, onWait);
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(100);
  await expect(save).resolves.toEqual({ inserted: 1, skipped: 0, unavailable: [] });
});
