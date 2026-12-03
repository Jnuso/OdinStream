// @vitest-environment jsdom
import { clearCatalogCache } from "../src/data/catalogCache";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Library from "../src/components/Library";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { clearCatalogCache(); cleanup(); vi.unstubAllGlobals(); });

function fixture() {
  const entries = [
    { id: "first", media_type: "movie", tmdb_id: 1, status: "watchlist" },
    { id: "second", media_type: "tv", tmdb_id: 2, status: "completed" },
    { id: "third", media_type: "movie", tmdb_id: 3, status: "watched" },
    { id: "fourth", media_type: "tv", tmdb_id: 4, status: "dropped" },
    { id: "fifth", media_type: "tv", tmdb_id: 5, status: "watching" },
    { id: "extra", media_type: "movie", tmdb_id: 7, status: "watched" },
    { id: "sixth", media_type: "tv", tmdb_id: 6, status: "paused" },
    { id: "new-show", media_type: "tv", tmdb_id: 8, status: "watchlist" },
  ];
  const titles = ["Dune", "Severance", "Alien", "Lost", "Andor", "Fargo", "Arrival", "Slow Horses"];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname;
    if (init?.method === "DELETE") {
      entries.splice(entries.findIndex(item => path.endsWith(item.id)), 1);
      return new Response(null, { status: 204 });
    }
    if (init?.method === "PATCH") {
      const entry = entries.find(item => path.endsWith(item.id))!;
      entry.status = JSON.parse(String(init.body)).status;
      return Response.json(entry);
    }
    if (path.endsWith("/fifth/episodes") && !init?.method) {
      return Response.json({ items: [{ season_number: 1, episode_number: 1 }], last_watched: { season_number: 1, episode_number: 1 } });
    }
    if (path.endsWith("/tv/5/seasons/1")) {
      return Response.json({ episodes: [{ episode_number: 1, name: "First" }, { episode_number: 2, name: "Second" }] });
    }
    if (path.endsWith("/episodes")) return Response.json({ items: [], last_watched: null });
    if (path === "/api/me/saved-titles") {
      if (init?.method === "POST") {
        const restored = { id: "restored", ...JSON.parse(String(init.body)) };
        entries.unshift(restored);
        return Response.json(restored, { status: 201 });
      }
      const status = url.searchParams.get("status");
      const group = url.searchParams.get("group");
      const media = url.searchParams.get("media_type");
      const statuses = status ? [status] : group === "in-progress" ? ["watching", "paused"]
        : ["watched", "completed"];
      const items = entries.filter(item => statuses.includes(item.status) && (!media || media === item.media_type));
      if (group === "in-progress") items.sort((a, b) => Number(a.status === "paused") - Number(b.status === "paused"));
      const offset = Number(url.searchParams.get("offset"));
      return Response.json({ items: items.slice(offset, offset + 2), next_offset: offset + 2 < items.length ? offset + 2 : null });
    }
    return Response.json({ name: titles[Number(path.split("/").at(-1)) - 1], poster_path: null, release_date: "2022-01-01",
      seasons: path.endsWith("/tv/5") ? [{ season_number: 1, name: "Season 1", episode_count: 2 }] : [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function selectView(name: string) {
  fireEvent.click(screen.getByRole("button", { name, exact: true }));
}

it("groups completed shows with watched movies and keeps hidden shows separate", async () => {
  const fetchMock = fixture();
  render(<Library token="token" />);
  await screen.findByText("Andor");
  expect(screen.getByRole("button", { name: "Watching", pressed: true })).toBeTruthy();
  selectView("Watched");
  await screen.findByText("Severance");
  await screen.findByText("Alien");
  expect(screen.queryByText("Lost")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes("offset=2&group=finished"))).toBe(true));
  selectView("Stopped");
  await screen.findByText("Lost");
  selectView("Watching");
  await screen.findByText("Andor");
  expect(screen.getByText("Paused, 1 show").closest("details")?.open).toBe(false);
});

it("loads completed show progress only after expanding its checklist", async () => {
  const fetchMock = fixture();
  render(<Library token="token" />);
  selectView("Watched");
  await screen.findByText("Severance");
  const progressRequests = () => fetchMock.mock.calls.filter(([input]) =>
    String(input).endsWith("/api/me/saved-titles/second/episodes"),
  );
  expect(progressRequests()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Episode progress for Severance" }));
  await screen.findByText(/0 episodes marked watched/);
  expect(progressRequests()).toHaveLength(1);
});

it("removes a title immediately and restores its previous status with Undo", async () => {
  const fetchMock = fixture();
  render(<Library token="token" />);
  selectView("Watchlist");
  await screen.findByText("Dune");
  const menu = screen.getByLabelText("Actions for Dune").closest("details")!;
  menu.open = true;
  fireEvent.click(within(menu).getByRole("button", { name: "Remove from library", exact: true }));
  await screen.findByText("Removed Dune.");
  expect(screen.queryByRole("link", { name: "Dune" })).toBeNull();
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
  const undo = screen.getByRole<HTMLButtonElement>("button", { name: "Undo" });
  await waitFor(() => expect(undo.disabled).toBe(false));
  fireEvent.click(undo);
  await screen.findByRole("link", { name: "Dune" });
  expect(fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body)
    .toBe(JSON.stringify({ media_type: "movie", tmdb_id: 1, status: "watchlist" }));
});

it("opens the selected title using its media type and TMDB id", async () => {
  fixture();
  render(<Library token="token" />);
  selectView("Watchlist");
  fireEvent.click(await screen.findByRole("link", { name: "Dune", exact: true }));
  expect(window.location.hash).toBe("#/title/movie/1");
  window.history.replaceState(null, "", "/");
});

it("keeps the original status on failure and moves the title on success", async () => {
  const original = fixture();
  let fail = true;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH" && fail) {
      fail = false;
      return Promise.resolve(Response.json({ message: "Could not save status." }, { status: 503 }));
    }
    return original(input, init);
  }));
  render(<Library token="token" />);
  selectView("Watchlist");
  selectView("Movies");
  const status = await screen.findByRole("button", { name: "Mark watched" });
  fireEvent.click(status);
  expect((await screen.findByRole("alert")).textContent).toContain("Could not save status");
  expect(screen.getByText("Dune")).toBeTruthy();
  fireEvent.click(status);
  await screen.findByText("Your watchlist is empty");
  selectView("Watched");
  await screen.findByText("Dune");
});

it("focuses the library heading after marking a watchlist movie watched", async () => {
  fixture();
  render(<Library token="token" />);
  selectView("Watchlist");
  selectView("Movies");
  const mark = await screen.findByRole("button", { name: "Mark watched" });
  mark.focus();
  fireEvent.click(mark);
  await screen.findByText("Your watchlist is empty");
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "My Library" }));
});

it("shows season progress and moves a stopped show out of Watching", async () => {
  fixture();
  render(<Library token="token" />);
  const progress = await screen.findByRole<HTMLProgressElement>("progressbar", { name: "Season 1 episodes watched" });
  expect([progress.value, progress.max]).toEqual([1, 2]);
  expect(screen.getByText("Season 1, 1 of 2 watched")).toBeTruthy();
  const menu = screen.getByLabelText("Actions for Andor").closest("details")!;
  menu.open = true;
  fireEvent.click(within(menu).getByRole("button", { name: "Stop watching" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Andor" })).toBeNull());
  selectView("Watched");
  selectView("Stopped");
  await screen.findByRole("link", { name: "Andor" });
});

it("starts a show directly from the Watchlist", async () => {
  fixture();
  render(<Library token="token" />);
  selectView("Watchlist");
  selectView("Shows");
  await screen.findByText("Show, 2022");
  selectView("Start watching");
  await screen.findByRole("heading", { name: "Your watchlist is empty" });
  selectView("Watching");
  await screen.findByRole("link", { name: "Slow Horses" });
});


it.each([["Pause", false], ["Resume watching", false], ["Pause", true], ["Resume watching", true]] as const)("keeps a stable focus target after %s moves a Library row (moved away: %s)", async (action, movedAway) => {
  const original = fixture();
  let finish!: () => void;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") return new Promise<Response>(resolve => { finish = () => { void original(input, init).then(resolve); }; });
    return original(input, init);
  }));
  render(<><Library token="token" /><button>Other action</button></>);
  await screen.findByText("Andor");
  if (action === "Resume watching") screen.getByText("Paused, 1 show").closest("details")!.open = true;
  const menu = screen.getByLabelText(`Actions for ${action === "Pause" ? "Andor" : "Fargo"}`).closest("details")!;
  menu.open = true;
  const button = within(menu).getByRole("button", { name: action, exact: true });
  button.focus();
  fireEvent.click(button);
  const other = screen.getByRole("button", { name: "Other action" });
  if (movedAway) other.focus();
  await act(async () => finish());
  await waitFor(() => expect(document.activeElement).toBe(movedAway ? other : screen.getByRole("heading", { name: "My Library" })));
});
