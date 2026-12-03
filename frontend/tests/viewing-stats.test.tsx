// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ViewingStats from "../src/components/ViewingStats";
import { createPageCache } from "../src/data/pageCache";
import { fetchViewingStats } from "../src/data/viewingStats";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("reloads from the first page after viewing history shrinks", async () => {
  const original = { titles: 17, movies: 17, shows: 0, next_offset: 16, ratings: [],
    catalog: { minutes: 1000, runtime_titles: 16, genre_titles: 0, genres: [] } };
  const updated = { ...original, titles: 12, movies: 12, next_offset: null,
    catalog: { ...original.catalog, minutes: 600, runtime_titles: 12 } };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(original))
    .mockResolvedValueOnce(Response.json({ error: "stats_page_not_found", message: "Reload your stats." }, { status: 404 }))
    .mockResolvedValueOnce(Response.json(updated));
  vi.stubGlobal("fetch", request);
  const cache = createPageCache(() => fetchViewingStats("token"));
  render(<ViewingStats token="token" cache={cache} onLibrary={() => {}} />);

  fireEvent.click(await screen.findByRole("button", { name: "Include older titles" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reload stats" }));

  await screen.findByText("Runtime available for 12 of 12 titles.");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(request.mock.calls.map(([url]) => new URL(String(url), window.location.origin).search))
    .toEqual(["?offset=0", "?offset=16", "?offset=0"]);
});

it("retries an older stats page without losing totals or counting the page twice", async () => {
  let olderReads = 0;
  const request = vi.fn(async (url: string) => {
    const older = url.endsWith("offset=16");
    if (older && ++olderReads === 1) return Response.json({}, { status: 503 });
    return Response.json({
      titles: older ? 16 : 17, movies: older ? 14 : 15, shows: 2, next_offset: older ? null : 16,
      catalog: { minutes: older ? 90 : 1000, runtime_titles: older ? 1 : 14, genre_titles: older ? 1 : 16,
        genres: [{ name: "Comedy", count: older ? 1 : 8 }] },
      ratings: older ? [] : [{ stars: 4.5, count: 3 }],
    });
  });
  vi.stubGlobal("fetch", request);
  const view = render(<ViewingStats token="token" onLibrary={() => {}} />);
  await screen.findByText("Runtime available for 14 of 17 titles.");
  expect(screen.getByText(/reflect the titles loaded so far/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Include older titles" }));
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByText("Runtime available for 14 of 17 titles.")).toBeTruthy();
  expect(screen.getByText(/reflect the titles loaded so far/)).toBeTruthy();
  fireEvent.click(retry);
  await screen.findByText("Runtime available for 15 of 17 titles.");
  expect(screen.queryByText(/reflect the titles loaded so far/)).toBeNull();
  expect(screen.getByText("18 h 10 min")).toBeTruthy();
  expect(within(screen.getByText("4.5 stars").closest("li")!).getByText("3")).toBeTruthy();
  expect(within(screen.getByText("Comedy").closest("li")!).getByText("9")).toBeTruthy();
  view.rerender(<ViewingStats token="renewed-token" onLibrary={() => {}} />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  expect(screen.getByText("18 h 10 min")).toBeTruthy();
});
