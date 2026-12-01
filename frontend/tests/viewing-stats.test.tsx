// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ViewingStats from "../src/components/ViewingStats";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
