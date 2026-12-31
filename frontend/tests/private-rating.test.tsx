// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import TrackingDialogs from "../src/components/TrackingDialogs";
import { TrackingContext, type TrackingActions } from "../src/components/TrackingContext";
import type { Play } from "../src/data/tracking";

const title = { id: 7, media_type: "tv" as const, name: "The Annex", release_date: null, overview: "", poster_path: null };
const watch = { id: "event", season_number: 1, episode_number: 6, episode_name: "The floor below",
  watched_at: new Date().toISOString(), note: null, rating: null } as Play;

function open(rating: number | null = null) {
  const actions = { open: vi.fn(), save: vi.fn(), remove: vi.fn(), pending: () => false } as unknown as TrackingActions;
  const play = { ...watch, rating };
  render(<TrackingContext value={actions}><TrackingDialogs
    dialog={{ view: "saved", title, play }} feedback={null} /></TrackingContext>);
  return { actions, play, score: screen.getByRole("spinbutton", { name: "Episode rating" }) as HTMLInputElement };
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(cleanup);

it("offers a half-star for every point, accepts tenths and edits the same play", () => {
  const { score, play, actions } = open();
  expect(screen.getAllByRole("radio")).toHaveLength(10);
  fireEvent.click(screen.getByRole("radio", { name: "3.5 stars · 7 out of 10" }));
  expect(score.value).toBe("7");
  fireEvent.change(score, { target: { value: "8.3" } });
  expect(score.checkValidity()).toBe(true);
  expect(screen.getByRole("radiogroup").querySelectorAll(":checked")).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("Private note"), { target: { value: "A strong ending." } });
  fireEvent.click(screen.getByRole("button", { name: "Save details" }));
  expect(actions.save).toHaveBeenCalledExactlyOnceWith(title, play, { rating: 8.3, note: "A strong ending." });
});

it("supports an unrated watch without sending another change", () => {
  const { score, actions } = open();
  fireEvent.click(screen.getByRole("radio", { name: "5 stars · 10 out of 10" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(score.value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(actions.open).toHaveBeenCalledWith(null);
  expect(actions.save).not.toHaveBeenCalled();
  expect(actions.remove).not.toHaveBeenCalled();
});

it("can clear a previous score and mark a date unknown without deleting the play", () => {
  const { actions, play, score } = open(8.3);
  for (const invalid of ["0", "8.35", "11"]) {
    fireEvent.change(score, { target: { value: invalid } });
    expect(score.checkValidity()).toBe(false);
  }
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  fireEvent.click(screen.getByRole("button", { name: "Change date" }));
  fireEvent.click(screen.getByRole("button", { name: "Set date to unknown" }));
  fireEvent.click(screen.getByRole("button", { name: "Save details" }));
  expect(actions.save).toHaveBeenCalledWith(title, play, { rating: null, watched_at: null });
});

it("undo targets the saved play alone", () => {
  const { actions, play } = open();
  fireEvent.click(screen.getByRole("button", { name: "Undo watch" }));
  expect(actions.remove).toHaveBeenCalledExactlyOnceWith(title, play, true);
});
