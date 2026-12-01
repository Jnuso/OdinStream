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
const candidates = [{ tmdb_id: 91, name: "The Gift", year: 2000 }, { tmdb_id: 92, name: "The Gift", year: 2015 }];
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

it("imports a ZIP from the empty Library, confirms a remake, fixes a missing film, and refreshes the Library", async () => {
  window.history.replaceState(null, "", "/#/library");
  const calls: { path: string; rows: unknown; token: string | null }[] = [];
  let saved: { id: string; media_type: "movie"; tmdb_id: number; status: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/setup")) return Response.json({ setup_complete: true });
    if (url.pathname.endsWith("/profile")) return Response.json(profile);
    if (url.pathname.endsWith("/saved-titles")) return Response.json({ items: saved, next_offset: null });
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
  fireEvent.click(await screen.findByRole("button", { name: "Coming from Letterboxd?" }));
  const dialog = screen.getByRole("dialog", { name: "Import your library" });
  const zip = new NodeFile([readFileSync(new NodeURL("./fixtures/letterboxd.zip", import.meta.url))], "letterboxd.zip");
  fireEvent.change(within(dialog).getByLabelText("Letterboxd export"), { target: { files: [zip] } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Find matches" }));

  await within(dialog).findByText("1 matched", {}, { timeout: 5000 });
  expect(within(dialog).getByText("1 need review")).toBeTruthy();
  expect(within(dialog).getByText("1 not found")).toBeTruthy();
  expect(calls.map(call => call.path)).toEqual(["/api/me/import/match"]);
  expect(calls[0]).toMatchObject({ rows: [
    { name: watched.name, year: 2001, status: "watched" },
    { name: "The Gift", year: 2000, status: "watched" },
    { name: "Unknown Film", year: 1920, status: "watchlist" },
  ], token: "Bearer session-token" });

  fireEvent.change(within(dialog).getByRole("combobox", { name: "Match for The Gift" }), { target: { value: "91" } });
  const missingRow = within(dialog).getByRole("combobox", { name: "Match for Unknown Film" }).closest("li")!;
  fireEvent.click(within(missingRow).getByRole("button", { name: "Search for a movie" }));
  fireEvent.change(within(missingRow).getByRole("searchbox", { name: "Movie title" }), { target: { value: "Known Film" } });
  fireEvent.click(within(missingRow).getByRole("button", { name: "Search", exact: true }));
  fireEvent.click(await within(missingRow).findByRole("button", { name: "Known Film (1920)" }));

  // Advance the import's pacing window without waiting in real time.
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 3000);
  fireEvent.click(within(dialog).getByRole("button", { name: "Import 3 films" }));
  await within(dialog).findByText("2 added, 0 already in your library, 1 skipped.");
  expect(calls[1]).toMatchObject({ path: "/api/me/import/commit", rows: [
    { tmdb_id: 194, media_type: "movie", status: "watched" },
    { tmdb_id: 91, media_type: "movie", status: "watched" },
    { tmdb_id: 19, media_type: "movie", status: "watchlist" },
  ] });
  expect(within(dialog).getByRole("button", { name: "Download skipped films" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "View library" }));
  await screen.findByRole("button", { name: watched.name });
  expect(screen.queryByRole("dialog", { name: "Import your library" })).toBeNull();
}, 10000);

it("opens the importer from the signed-in profile settings", async () => {
  window.history.replaceState(null, "", "/#/profile/me/settings");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/setup")) return Response.json({ setup_complete: true });
    if (path.endsWith("/profile")) return Response.json(profile);
    return Response.json({ items: [], next_offset: null });
  }));
  render(<App />);
  act(() => auth.changed!("SIGNED_IN", session));
  fireEvent.click(await screen.findByRole("button", { name: "Import from Letterboxd" }));
  expect(screen.getByRole("dialog", { name: "Import your library" })).toBeTruthy();
});
