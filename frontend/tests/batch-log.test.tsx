// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import BatchLog from "../src/components/BatchLog";
import { TrackingContext, type TrackingActions, type TrackingDialog } from "../src/components/TrackingContext";

const title = { id: 7, media_type: "tv" as const, name: "Signal North", release_date: null, overview: "", poster_path: null };
const dialog = { view: "select" as const, title, season: 2, watched: new Set(["S2 E2"]),
  episodes: ["In transit", "The wind", "Southbound"].map((name, i) => ({ name, episode_number: i + 1 })) };

function mount(value: Extract<TrackingDialog, { view: "select" | "batch" }> = dialog) {
  const logBatch = vi.fn();
  const actions = { open: vi.fn(), logBatch, pending: () => false } as unknown as TrackingActions;
  render(<TrackingContext value={actions}><BatchLog dialog={value} /></TrackingContext>);
  return { logBatch, actions };
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
afterEach(cleanup);

it("selects only unwatched episodes, saves one date, and uses stable IDs across retries", () => {
  const { logBatch } = mount();
  click("Log 0 episodes");
  expect(logBatch).not.toHaveBeenCalled();
  click("Select unwatched");
  click("Set date to unknown");
  click("Log 2 episodes");
  click("Log 2 episodes");
  const batch = logBatch.mock.calls[0][1];
  expect(batch).toEqual({ tmdb_id: 7, season_number: 2, watched_at: null,
    episodes: [{ id: expect.any(String), episode_number: 1 }, { id: expect.any(String), episode_number: 3 }] });
  expect(batch.episodes[0].id).not.toEqual(batch.episodes[1].id);
  expect(logBatch.mock.calls[1][1]).toEqual(batch);
});

it("counts explicit rewatches and clears selections without logging", () => {
  const { logBatch } = mount();
  fireEvent.click(screen.getByRole("checkbox", { name: /The wind/ }));
  expect(screen.getByText("1 rewatch")).toBeDefined();
  click("Clear");
  expect(screen.queryByText("1 rewatch")).toBeNull();
  expect(logBatch).not.toHaveBeenCalled();
  click("Select unwatched");
  fireEvent.click(screen.getByRole("checkbox", { name: /The wind/ }));
  click("Log 3 episodes");
  expect(logBatch.mock.calls[0][1].watched_at).toBeUndefined();
  expect(logBatch.mock.calls[0][1].episodes.map((row: { episode_number: number }) => row.episode_number)).toEqual([1,2,3]);
});

it("undo reuses the saved receipt, even when episodes had previous plays", () => {
  const batch = { tmdb_id: 7, season_number: 2, episodes: [{ id: "new", episode_number: 2 }] };
  const { logBatch } = mount({ view: "batch", title, batch });
  click("Undo");
  expect(logBatch).toHaveBeenCalledExactlyOnceWith(title, batch, true);
});
