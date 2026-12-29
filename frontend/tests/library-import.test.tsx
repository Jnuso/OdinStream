// @vitest-environment jsdom
import { File as NodeFile } from "node:buffer";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import { clearCatalogCache } from "../src/data/catalogCache";

const auth = vi.hoisted(() => ({ changed: null as ((event: string, session: Session | null) => void) | null }));
vi.mock("../src/data/auth", () => ({ authCallbackError: null, supabase: { auth: {
  onAuthStateChange(callback: typeof auth.changed) { auth.changed = callback; return { data: { subscription: { unsubscribe() {} } } }; },
} } }));

const owner = "11111111-1111-4111-8111-111111111111";
const profile = { id: owner, display_name: "Maya", handle: "maya", bio: "", visibility: "public", post_count: 0, follower_count: 0, following_count: 0 };
const session = { user: { id: owner }, access_token: "session-token" } as Session;
const candidates = [
  { tmdb_id: 91, name: "The Gift", year: 2000, poster_path: "/gift-one.jpg", overview: "A package arrives in a small town." },
  { tmdb_id: 92, name: "The Gift", year: 2000, poster_path: "/gift-two.jpg", overview: "A musician receives an unexpected invitation." },
];
const watched = { tmdb_id: 194, name: 'Amélie, with "Quotes"', year: 2001 };
const correction = { id: 19, name: "Known Film", release_date: "1920-02-20" };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

afterEach(() => {
  cleanup();
  clearCatalogCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  auth.changed = null;
  window.history.replaceState(null, "", "/");
});

async function openImportFromLibrary() {
  const trigger = await screen.findByRole("button", { name: "Import library" });
  expect(screen.getByRole("link", { name: "Statistics" }).getAttribute("href")).toBe("#/stats");
  fireEvent.click(trigger);
}

it("imports a ZIP from the empty Library, confirms a remake, fixes a missing film, and refreshes the Library", async () => {
  window.history.replaceState(null, "", "/#/library");
  const calls: { path: string; rows: unknown; token: string | null }[] = [];
  let saved: { id: string; media_type: "movie"; tmdb_id: number; status: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/setup")) return Response.json({ setup_complete: true });
    if (url.pathname.endsWith("/profile")) return Response.json(profile);
    if (url.pathname.endsWith("/saved-titles")) return Response.json({ items: saved, next_offset: null });
    if (url.pathname.endsWith("/collection")) return Response.json({
      items: saved.map(item => ({ ...item, ...[watched, ...candidates].find(film => film.tmdb_id === item.tmdb_id),
        id: item.tmdb_id, entry_id: item.id, media_type: "movie", plays: 1 })), next_offset: null,
    });
    if (url.pathname.includes("/api/me/import/")) {
      const { rows } = JSON.parse(String(options?.body));
      calls.push({ path: url.pathname, rows, token: new Headers(options?.headers).get("Authorization") });
      if (url.pathname.endsWith("/match")) return Response.json({ results: [
        { state: "matched", candidates: [watched] }, { state: "review", candidates }, { state: "not_found", candidates: [] },
      ] });
      saved = rows.filter((row: { tmdb_id: number }) => row.tmdb_id !== 19)
        .map((row: { tmdb_id: number }) => ({ ...row, id: String(row.tmdb_id) }));
      return Response.json({ inserted: 2, skipped: 1, unavailable: [19] });
    }
    if (url.pathname === "/api/catalog/search") {
      expect(url.searchParams.get("media_type")).toBe("movie");
      expect(url.searchParams.get("query")).toBe("Known Film");
      return Response.json({ items: [correction] });
    }
    if (url.pathname.startsWith("/api/catalog/movie/")) {
      const title = [watched, ...candidates].find(movie => url.pathname.endsWith(`/${movie.tmdb_id}`));
      return Response.json(title);
    }
    return Response.json({ items: [], next_offset: null });
  }));

  render(<App />);
  act(() => auth.changed!("SIGNED_IN", session));
  await openImportFromLibrary();
  const dialog = await screen.findByRole("dialog", { name: "Import your library" });
  const zip = new NodeFile([readFileSync(new NodeURL("./fixtures/letterboxd.zip", import.meta.url))], "letterboxd.zip");
  fireEvent.change(within(dialog).getByLabelText("Letterboxd export"), { target: { files: [zip] } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Find matches" }));

  await within(dialog).findByRole("button", { name: "1 need review" }, { timeout: 5000 });
  const matchResults = within(dialog).getByRole("list", { name: "Match results" });
  expect(within(matchResults).getByRole("button", { name: "All (3)" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(matchResults).getByText("1 matched")).toBeTruthy();
  expect(matchResults.getAttribute("aria-live")).toBe("polite");
  expect(matchResults.getAttribute("aria-atomic")).toBe("true");
  expect(within(dialog).getByText("1 need review")).toBeTruthy();
  expect(within(dialog).getByText("1 not found")).toBeTruthy();
  expect(calls.map(call => call.path)).toEqual(["/api/me/import/match"]);
  expect(calls[0]).toMatchObject({ rows: [
    { name: watched.name, year: 2001, status: "watched" },
    { name: "The Gift", year: 2000, status: "watched" },
    { name: "Unknown Film", year: 1920, status: "watchlist" },
  ], token: "Bearer session-token" });

  const matches = within(dialog).getByRole("group", { name: "Match for The Gift" });
  expect(Array.from(matches.querySelectorAll("img"), image => image.getAttribute("src"))).toEqual([
    "https://image.tmdb.org/t/p/w185/gift-one.jpg", "https://image.tmdb.org/t/p/w185/gift-two.jpg",
  ]);
  expect(within(matches).getByText(candidates[0].overview)).toBeTruthy();
  expect(within(matches).getByText(candidates[1].overview)).toBeTruthy();
  fireEvent.click(within(matches).getByRole("radio", { name: "The Gift (2000) · TMDB 91" }));
  expect(within(dialog).getByText("2 matched")).toBeTruthy();
  expect(within(dialog).getByText("0 need review")).toBeTruthy();
  const missingRow = within(dialog).getByRole("checkbox", { name: "Include Unknown Film" }).closest("li")!;
  const searchTrigger = within(missingRow).getByRole("button", { name: "Search for a movie" });
  fireEvent.click(searchTrigger);
  fireEvent.change(within(missingRow).getByRole("searchbox", { name: "Movie title" }), { target: { value: "Known Film" } });
  fireEvent.click(within(missingRow).getByRole("button", { name: "Search", exact: true }));
  const result = await within(missingRow).findByRole("button", { name: "Known Film (1920)" });
  result.focus();
  fireEvent.click(result);
  expect(document.activeElement).toBe(searchTrigger);
  expect(searchTrigger.getAttribute("aria-expanded")).toBe("false");
  expect(within(matchResults).getByText("3 matched")).toBeTruthy();
  expect(within(matchResults).getByText("0 not found")).toBeTruthy();

  // Advance the import's pacing window without waiting in real time.
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 3000);
  fireEvent.click(within(dialog).getByRole("button", { name: "Import 3 films" }));
  await within(dialog).findByText("Films added: 2. Already in your library: 0. Films skipped: 1.");
  expect(calls[1]).toMatchObject({ path: "/api/me/import/commit", rows: [
    { tmdb_id: 194, media_type: "movie", status: "watched" },
    { tmdb_id: 91, media_type: "movie", status: "watched" },
    { tmdb_id: 19, media_type: "movie", status: "watchlist" },
  ] });
  expect(within(dialog).getByRole("button", { name: "Download skipped films" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "View library" }));
  fireEvent.click(await screen.findByRole("link", { name: "Recently watched" }));
  await screen.findByRole("link", { name: `Preview ${watched.name}` });
  expect(screen.queryByRole("dialog", { name: "Import your library" })).toBeNull();
}, 10000);

it("opens the importer from the signed-in profile settings", async () => {
  window.history.replaceState(null, "", "/#/profile/me/settings/data");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/setup")) return Response.json({ setup_complete: true });
    if (path.endsWith("/profile")) return Response.json(profile);
    return Response.json({ items: [], next_offset: null });
  }));
  render(<App />);
  act(() => auth.changed!("SIGNED_IN", session));
  fireEvent.click(await screen.findByRole("button", { name: "Import library" }));
  expect(await screen.findByRole("dialog", { name: "Import your library" })).toBeTruthy();
});

it.each([false, true])("imports Trakt titles from the preview with edits enabled: %s", async (editPreview) => {
  window.history.replaceState(null, "", "/#/library");
  const calls: { path: string; rows: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/setup")) return Response.json({ setup_complete: true });
    if (path.endsWith("/profile")) return Response.json(profile);
    if (path === "/api/catalog/tv/11") {
      return Response.json({ name: "A show", poster_path: "/show.jpg", overview: "Two friends investigate a mystery." });
    }
    if (path === "/api/catalog/search") {
      return Response.json({ items: [{ id: 13, name: "Corrected film", release_date: "2020-01-01" }] });
    }
    if (path.includes("/api/me/import/")) {
      calls.push({ path, rows: JSON.parse(String(options?.body)).rows });
      if (path.endsWith("/match")) return Response.json({ results: [{ state: "matched", candidates: [{ tmdb_id: 12, name: "Older film", year: 1998 }] }] });
      if (path.endsWith("/tv")) return Response.json({ shows_added: editPreview ? 1 : 2, episodes_added: 1, unavailable: [] });
      return Response.json({ inserted: editPreview ? 1 : 2, skipped: 0, unavailable: [] });
    }
    return Response.json({ items: [], next_offset: null });
  }));

  render(<App />);
  act(() => auth.changed!("SIGNED_IN", session));
  await openImportFromLibrary();
  const dialog = within(await screen.findByRole("dialog", { name: "Import your library" }));
  fireEvent.change(dialog.getByLabelText("Import source"), { target: { value: "trakt" } });
  const history = new NodeFile(["watched_at,type,title,year,tmdb_id,season_number,episode_number,episode_tmdb_id\n",
    "2026-12-01,movie,Current film,2020,10,,,\n2026-11-30T20:00:00Z,episode,A show,2021,11,1,2,99\n"], "history.csv");
  const watchlist = new NodeFile(["type,title,year,tmdb_id\nmovie,Older film,1998,\nshow,Another show,2021,20\n"], "watchlist.csv");
  fireEvent.change(dialog.getByLabelText("Trakt history CSV"), { target: { files: [history] } });
  fireEvent.change(dialog.getByLabelText("Trakt watchlist CSV"), { target: { files: [watchlist] } });
  fireEvent.click(dialog.getByRole("button", { name: "Find matches" }));
  await dialog.findByText("2 TV rows ready to verify");
  const tvSynopsis = await dialog.findByText("Two friends investigate a mystery.");
  expect(tvSynopsis.closest("li")?.querySelector("img")?.src).toBe("https://image.tmdb.org/t/p/w185/show.jpg");
  expect(calls).toEqual([{ path: "/api/me/import/match", rows: [{ name: "Older film", year: 1998, status: "watchlist" }] }]);
  if (editPreview) {
    const preview = dialog.getByRole("list", { name: "Import preview" });
    const filmRow = within(preview).getByRole("checkbox", { name: "Include Current film" }).closest("li")!;
    fireEvent.change(within(filmRow).getByRole("combobox", { name: "Status for Current film" }), { target: { value: "watchlist" } });
    fireEvent.click(within(filmRow).getByRole("button", { name: "Change match" }));
    fireEvent.change(within(filmRow).getByRole("searchbox", { name: "Movie title" }), { target: { value: "Corrected film" } });
    fireEvent.click(within(filmRow).getByRole("button", { name: "Search", exact: true }));
    fireEvent.click(await within(filmRow).findByRole("button", { name: "Corrected film (2020)" }));
    expect(within(filmRow).getByText("Corrected film (2020)")).toBeTruthy();

    fireEvent.click(within(preview).getByRole("checkbox", { name: "Include Older film" }));
    fireEvent.click(within(preview).getByRole("checkbox", { name: /Include Another show/ }));
    expect(dialog.getByText("2 excluded")).toBeTruthy();

    fireEvent.click(within(preview).getByRole("button", { name: "Edit episode" }));
    fireEvent.change(within(preview).getByRole("spinbutton", { name: "Episode" }), { target: { value: "3" } });
    fireEvent.click(within(preview).getByRole("button", { name: "Update episode" }));
    expect(within(preview).getByText("Season 1, episode 3 · Watched")).toBeTruthy();
    expect(calls).toHaveLength(1);
  }

  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => { now += 3000; return now; });
  const count = editPreview ? 1 : 2;
  fireEvent.click(dialog.getByRole("button", { name: editPreview ? "Import 1 film and 1 TV row" : "Import 2 films and 2 TV rows" }));
  await dialog.findByText(`TV shows added: ${count}. Episodes marked watched: 1. TV rows unavailable: 0.`);
  expect(dialog.getByText(`Films added: ${count}. Already in your library: 0. Films skipped: 0.`)).toBeTruthy();
  if (editPreview) {
    expect(calls.slice(1)).toEqual([
      { path: "/api/me/import/commit", rows: [{ tmdb_id: 13, media_type: "movie", status: "watchlist" }] },
      { path: "/api/me/import/tv", rows: [{ tmdb_id: 11, season_number: 1, episode_number: 3, watched_at: "2026-11-30T20:00:00.000Z" }] },
    ]);
    return;
  }
  expect(calls[1]).toEqual({ path: "/api/me/import/commit", rows: [
    { tmdb_id: 10, media_type: "movie", status: "watched" },
    { tmdb_id: 12, media_type: "movie", status: "watchlist" },
  ] });
  expect(calls[2]).toEqual({ path: "/api/me/import/tv", rows: [
    { tmdb_id: 11, season_number: 1, episode_number: 2, episode_tmdb_id: 99, watched_at: "2026-11-30T20:00:00.000Z" },
    { tmdb_id: 20 },
  ] });
});
