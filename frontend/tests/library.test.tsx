// @vitest-environment jsdom
import { clearCatalogCache } from "../src/data/catalogCache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Library from "../src/components/Library";
import { createLibraryCache } from "../src/data/libraryCache";

type Mark = { season_number: number; episode_number: number };
type Episode = { episode_number: number; name: string };

afterEach(() => { clearCatalogCache(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

it.each(["PATCH", "DELETE"])("invalidates the originating cache after a closed library %s", async method => {
  let finish!: (response: Response) => void;
  const request = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method) return new Promise<Response>(resolve => { finish = resolve; });
    return Promise.resolve(Response.json(String(input).includes("/api/catalog/")
      ? { name: "The Matrix", poster_path: null, seasons: [] }
      : { items: [{ id: "saved", media_type: "movie", tmdb_id: 603, status: "watchlist" }], next_offset: null }));
  });
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  const cache = createLibraryCache("token");
  const view = render(<Library routeFilter="watchlist" token="token" cache={cache} onActivityChange={changed} />);
  const mark = await screen.findByRole("button", { name: "Mark watched" });
  if (method === "PATCH") act(() => { mark.click(); mark.click(); });
  else {
    (await screen.findByLabelText("Actions for The Matrix")).closest("details")!.open = true;
    const remove = screen.getByRole("button", { name: "Remove from library", exact: true });
    act(() => { remove.click(); remove.click(); });
  }
  expect(request.mock.calls.filter(([, init]) => init?.method === method)).toHaveLength(1);
  const callsBeforeUnmount = request.mock.calls.length;
  view.unmount();
  await act(async () => finish(method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ id: "saved" })));
  expect(changed).toHaveBeenCalledOnce();
  expect(cache.page("watchlist").peekFresh()).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(callsBeforeUnmount);
});

it("shows wake-up feedback for a slow first page and clears it when the library loads", async () => {
  vi.useFakeTimers();
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  render(<Library routeFilter="watching" token="test-token" />);
  expect(screen.getByRole("status", { name: "Loading library…" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(4_000));
  expect(screen.getByRole("status", { name: "Waking up the server…" })).toBeTruthy();
  await act(async () => finish(Response.json({ items: [] })));
  expect(screen.getByRole("heading", { name: "Nothing in progress yet" })).toBeTruthy();
  expect(screen.queryByRole("status", { name: "Waking up the server…" })).toBeNull();
});

it("labels upcoming episodes by the local calendar and ignores past or invalid dates", async () => {
  vi.setSystemTime(new Date(2026, 11, 1, 23, 55));
  const shows = [
    [101, "Today’s show", "2026-12-01"],
    [102, "Friday’s show", "2026-12-04"],
    [103, "Next year’s show", "2027-01-01"],
    [104, "Old show", "2026-11-30"],
    [105, "Invalid date show", "2027-02-30"],
  ] as const;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me/saved-titles") return Response.json({ items: shows.map(([id]) => ({
      id: String(id), media_type: "tv", tmdb_id: id, status: "watching",
    })) });
    const show = shows.find(([id]) => path === `/api/catalog/tv/${id}`);
    return show ? Response.json({ name: show[1], poster_path: null, seasons: [], next_episode_air_date: show[2] })
      : Response.json({ items: [], last_watched: null });
  }));
  const { container } = render(<Library routeFilter="watching" token="test-token" />);
  await screen.findByText("Invalid date show");
  expect(screen.getByText("New episode today").getAttribute("datetime")).toBe("2026-12-01");
  expect(screen.getByText("New episode Friday").getAttribute("datetime")).toBe("2026-12-04");
  expect(screen.getByText("New episode Jan 1, 2027").getAttribute("datetime")).toBe("2027-01-01");
  expect(container.querySelectorAll("time")).toHaveLength(3);
});

it("renders a preloaded library row before catalog details arrive", async () => {
  let finishCatalog!: (response: Response) => void;
  const catalog = new Promise<Response>(resolve => { finishCatalog = resolve; });
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    if (String(input).includes("/api/me/saved-titles?offset=0")) {
      return Promise.resolve(Response.json({ items: [{ id: "show", media_type: "tv", tmdb_id: 42, status: "watching" }] }));
    }
    if (String(input).endsWith("/episodes")) return Promise.resolve(Response.json({ items: [], last_watched: null }));
    return catalog;
  });
  vi.stubGlobal("fetch", fetchMock);
  const cache = createLibraryCache("test-token");
  const preload = cache.page("watching").load();
  expect(cache.page("watching").load()).toBe(preload);
  await preload;

  render(<Library routeFilter="watching" token="test-token" cache={cache} />);
  expect(screen.getByText("Loading title details…")).toBeTruthy();
  expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/me/saved-titles?offset=0"))).toHaveLength(1);
  finishCatalog(Response.json({ name: "Ready to watch", poster_path: null, seasons: [] }));
  await screen.findByText("Ready to watch");
});

it("keeps loaded titles visible and retries a failed first-page refresh", async () => {
  let pageReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/me/saved-titles?")) {
      if (++pageReads === 2) return Response.json({}, { status: 503 });
      return Response.json({ items: pageReads === 1
        ? [{ id: "saved", media_type: "movie", tmdb_id: 101, status: "watchlist" }]
        : [] });
    }
    return Response.json({ name: "Saved movie", poster_path: null });
  }));
  const cache = createLibraryCache("test-token");
  const view = render(<Library routeFilter="watchlist" token="test-token" cache={cache} version={0} />);
  await screen.findByText("Saved movie");
  cache.invalidate();
  view.rerender(<Library routeFilter="watchlist" token="test-token" cache={cache} version={1} />);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByText("Saved movie")).toBeTruthy();
  fireEvent.click(retry);
  await screen.findByRole("heading", { name: "Your watchlist is empty" });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("retries only the catalog details for a saved title", async () => {
  let catalogReads = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/me/saved-titles?")) return Response.json({
      items: [{ id: "saved", media_type: "movie", tmdb_id: 102, status: "watchlist" }],
    });
    if (++catalogReads === 1) return Response.json({}, { status: 503 });
    return Response.json({ name: "Recovered movie", poster_path: null });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<Library routeFilter="watchlist" token="test-token" />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry title details" }));
  await screen.findByText("Recovered movie");
  expect(catalogReads).toBe(2);
  expect(fetchMock.mock.calls.filter(([path]) => String(path).includes("/api/me/saved-titles?"))).toHaveLength(1);
});

it("discards a pre-mutation response and keeps separate account caches", async () => {
  let finishPrevious!: (response: Response) => void;
  const fetchMock = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finishPrevious = resolve; }))
    .mockResolvedValueOnce(Response.json({ items: [], next_offset: 2 }))
    .mockResolvedValueOnce(Response.json({ items: [] }));
  vi.stubGlobal("fetch", fetchMock);
  const cache = createLibraryCache("first-token");
  const previous = cache.page("watchlist").load();
  cache.invalidate();
  await cache.page("watchlist").load();
  finishPrevious(Response.json({ items: [], next_offset: 1 }));
  await previous;
  expect(cache.page("watchlist").peek()?.next_offset).toBe(2);

  const other = createLibraryCache("second-token");
  expect(other.page("watchlist").peek()).toBeUndefined();
  await other.page("watchlist").load();
  expect(new Headers(fetchMock.mock.calls[2][1].headers).get("Authorization")).toBe("Bearer second-token");
});

function fixture(options: { episodes: Episode[] | null; missingSeason?: boolean; missingTitle?: boolean; failDelete?: boolean; lastWatched?: Mark }) {
  let watched: Mark[] = [
    { season_number: 1, episode_number: 1 },
    { season_number: 1, episode_number: 2 },
    { season_number: 2, episode_number: 1 },
  ];
  const requests: { path: string; method: string; authorization: string | null }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    const method = init?.method ?? "GET";
    requests.push({ path, method, authorization: new Headers(init?.headers).get("Authorization") });
    if (path === "/api/me/saved-titles") return json({ items: [{ id: "saved-show", media_type: "tv", tmdb_id: 42, status: "watching" }] });
    if (path === "/api/catalog/tv/42") {
      if (options.missingTitle) return json({ message: "Catalog unavailable" }, 503);
      return json({ name: "Show", seasons: options.missingSeason ? [] : [{ season_number: 1, name: "Season 1", episode_count: 3 }] });
    }
    if (path === "/api/catalog/tv/42/seasons/1") {
      return options.episodes === null ? json({ message: "Catalog unavailable" }, 503) : json({ episodes: options.episodes });
    }
    if (path === "/api/me/saved-titles/saved-show/episodes") return json({ items: watched, last_watched: options.lastWatched ?? watched.at(-1) ?? null });
    const match = path.match(/^\/api\/me\/saved-titles\/saved-show\/seasons\/(\d+)\/episodes\/(\d+)$/);
    if (method === "DELETE" && match) {
      if (options.failDelete) return json({ message: "Could not remove episode" }, 503);
      watched = watched.filter(item => item.season_number !== Number(match[1]) || item.episode_number !== Number(match[2]));
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { requests, marks: () => watched };
}

async function openSeason(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: /Episode progress for/ }));
  fireEvent.click(await screen.findByRole("button", { name }));
}

async function removeOnlyEpisodeOne(state: ReturnType<typeof fixture>) {
  const checkbox = await screen.findByRole("checkbox", { name: "Episode 1 (E1) · saved progress, details unavailable" }) as HTMLInputElement;
  expect(checkbox.checked).toBe(true);
  fireEvent.click(checkbox);
  await waitFor(() => expect(state.requests.filter(request => request.method === "DELETE")).toEqual([
    { path: "/api/me/saved-titles/saved-show/seasons/1/episodes/1", method: "DELETE", authorization: "Bearer test-token" },
  ]));
  await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Episode 1 (E1) · saved progress, details unavailable" })).toBeNull());
  expect(state.marks()).toEqual([{ season_number: 1, episode_number: 2 }, { season_number: 2, episode_number: 1 }]);
  expect((screen.getByRole("checkbox", { name: /Episode 2 \(E2\)/ }) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText(/2 episodes marked watched/)).toBeTruthy();
}

describe("saved TV episode progress", () => {
  it("uses the most recently marked episode rather than the furthest episode", async () => {
    fixture({ episodes: [{ episode_number: 1, name: "First" }, { episode_number: 2, name: "Second" }, { episode_number: 3, name: "Third" }], lastWatched: { season_number: 1, episode_number: 1 } });
    render(<Library routeFilter="watching" token="test-token" />);
    fireEvent.click(await screen.findByRole("button", { name: /Episode progress for/ }));
    expect((await screen.findByText(/Last watched: S1 E1\. Next: S1 E2/)).textContent).toContain("Second");
  });

  it("merges an omitted saved episode into the TMDB list and removes it individually", async () => {
    const state = fixture({ episodes: [{ episode_number: 2, name: "Known episode" }, { episode_number: 3, name: "Third episode" }] });
    const onActivityChange = vi.fn();
    render(<Library routeFilter="watching" token="test-token" onActivityChange={onActivityChange} />);
    await openSeason("Season 1");
    await screen.findByRole("checkbox", { name: "Known episode (E2)" });
    expect(screen.getAllByRole("checkbox").map(item => item.parentElement?.textContent?.trim())).toEqual([
      "Episode 1 (E1) · saved progress, details unavailable", "Known episode (E2)", "Third episode (E3)",
    ]);
    const checkbox = screen.getByRole("checkbox", { name: "Episode 1 (E1) · saved progress, details unavailable" }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Episode 1 (E1) · saved progress, details unavailable" })).toBeNull());
    expect(state.requests.filter(request => request.method === "DELETE")).toEqual([
      { path: "/api/me/saved-titles/saved-show/seasons/1/episodes/1", method: "DELETE", authorization: "Bearer test-token" },
    ]);
    expect(state.marks()).toEqual([{ season_number: 1, episode_number: 2 }, { season_number: 2, episode_number: 1 }]);
    expect((screen.getByRole("checkbox", { name: "Known episode (E2)" }) as HTMLInputElement).checked).toBe(true);
    expect(onActivityChange).toHaveBeenCalledOnce();
  });

  it("keeps saved episodes removable when TMDB returns an empty season", async () => {
    const state = fixture({ episodes: [] });
    render(<Library routeFilter="watching" token="test-token" />);
    await openSeason("Season 1");
    await screen.findByText("Season 1 · 0 of 0 listed episodes watched");
    expect((screen.getByRole("button", { name: "Mark season watched" }) as HTMLButtonElement).disabled).toBe(true);
    await removeOnlyEpisodeOne(state);
  });

  it("retains the saved selection when an individual removal fails", async () => {
    const state = fixture({ episodes: null, failDelete: true });
    const onActivityChange = vi.fn();
    render(<Library routeFilter="watching" token="test-token" onActivityChange={onActivityChange} />);
    await openSeason("Season 1");
    await screen.findByText("Catalog unavailable");
    const checkbox = await screen.findByRole("checkbox", { name: "Episode 1 (E1) · saved progress, details unavailable" }) as HTMLInputElement;
    fireEvent.click(checkbox);
    expect((await screen.findByRole("alert")).textContent).toBe("Could not remove episode");
    expect(onActivityChange).not.toHaveBeenCalled();
    expect((screen.getByRole("checkbox", { name: "Episode 1 (E1) · saved progress, details unavailable" }) as HTMLInputElement).checked).toBe(true);
    expect(state.marks()).toEqual([
      { season_number: 1, episode_number: 1 },
      { season_number: 1, episode_number: 2 },
      { season_number: 2, episode_number: 1 },
    ]);
  });

  it.each([
    { missingTitle: false, missingSeason: false, label: "unavailable episode metadata", season: "Season 1" },
    { missingTitle: false, missingSeason: true, label: "an omitted season", season: "Season 1 (saved progress)" },
    { missingTitle: true, missingSeason: false, label: "unavailable title metadata", season: "Season 1 (saved progress)" },
  ])("keeps saved episodes removable with $label", async ({ missingTitle, missingSeason, season }) => {
    const state = fixture({ episodes: null, missingTitle, missingSeason });
    render(<Library routeFilter="watching" token="test-token" />);
    await openSeason(season);
    expect((await screen.findByRole("alert")).textContent).toBe("Catalog unavailable");
    await removeOnlyEpisodeOne(state);
    const seasonTwo = screen.getByRole("button", { name: "Season 2 (saved progress)" });
    expect(within(seasonTwo).getByText("Season 2 (saved progress)")).toBeTruthy();
  });
});
