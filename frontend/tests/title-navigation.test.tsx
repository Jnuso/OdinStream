// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import App from "../src/App";
import TitleDetails from "../src/components/TitleDetails";
import ActorCredits from "../src/components/ActorCredits";
import Home from "../src/components/Home";
import { cachedCatalog, clearCatalogCache } from "../src/data/catalogCache";
import { createLibraryCache } from "../src/data/libraryCache";

const auth = vi.hoisted(() => ({ changed: null as ((event: string, session: Session | null) => void) | null }));
vi.mock("../src/data/auth", () => ({ authCallbackError: null, supabase: { auth: {
  onAuthStateChange(callback: typeof auth.changed) { auth.changed = callback; return { data: { subscription: { unsubscribe() {} } } }; },
} } }));

const id = "11111111-1111-4111-8111-111111111111";
const profile = { id, display_name: "Maya", handle: "maya", bio: "", visibility: "public", viewer_follows: false, post_count: 1, follower_count: 0, following_count: 0 };
const title = { id: 42, media_type: "tv", name: "Severance", poster_path: null, overview: "A show.", release_date: "2022-01-01", genres: [], seasons: [], runtime: null, availability: { flatrate: [], rent: [], buy: [], link: null } };
const post = { id: "post", media_type: "tv", tmdb_id: 42, title_name: "Severance", poster_path: null, release_date: "2022-01-01", rating: 4.5, review: "Great.", created_at: "2026-11-19T12:00:00Z", updated_at: "2026-11-19T12:00:00Z", author: profile };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); clearCatalogCache(); vi.useRealTimers(); vi.unstubAllGlobals(); auth.changed = null; window.history.replaceState(null, "", "/"); });

it.each([false, true])("preserves title-save focus without stealing it after the viewer moves away (%s)", async moveAway => {
  let finish!: (response: Response) => void;
  const request = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") return new Promise<Response>(resolve => { finish = resolve; });
    return Promise.resolve(Response.json(String(input).endsWith("/api/catalog/tv/42") ? title : { items: [] }));
  });
  vi.stubGlobal("fetch", request);
  const saved = vi.fn();
  render(<TitleDetails selection={{ media_type: "tv", id: 42 }} token="token"
    onClose={vi.fn()} onOpenTitle={vi.fn()} onSaved={saved} />);
  const add = await screen.findByRole("button", { name: "Add to watchlist" });
  add.focus();
  act(() => { add.click(); add.click(); });
  expect(request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(document.activeElement).toBe(add);
  expect(add.getAttribute("aria-disabled")).toBe("true");
  const close = screen.getByRole("button", { name: "Close Severance details" });
  if (moveAway) close.focus();
  await act(async () => finish(Response.json({ id: "saved" }, { status: 201 })));
  const status = await screen.findByRole("combobox", { name: "Viewing status" });
  expect(document.activeElement).toBe(moveAway ? close : status);
  expect(saved).toHaveBeenCalledOnce();
});

it("does not refresh a different account after an obsolete title save completes", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(Response.json(String(input).endsWith("/api/catalog/tv/42") ? title : { items: [] }))));
  const saved = vi.fn();
  const view = render(<TitleDetails selection={{ media_type: "tv", id: 42 }} token="old-token"
    onClose={vi.fn()} onOpenTitle={vi.fn()} onSaved={saved} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add to watchlist" }));
  view.unmount();
  await act(async () => finish(Response.json({ id: "saved" }, { status: 201 })));
  expect(saved).not.toHaveBeenCalled();
});

it("rechecks the library when a save completes across token renewal", async () => {
  let finish!: (response: Response) => void;
  let persisted = false;
  const request = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") return new Promise<Response>(resolve => { finish = resolve; });
    const path = String(input);
    return Promise.resolve(Response.json(path.endsWith("/api/catalog/tv/42") ? title
      : path.includes("/saved-titles?") ? { items: persisted
        ? [{ id: "saved", media_type: "tv", tmdb_id: 42, status: "watchlist" }] : [] }
      : { items: [] }));
  });
  vi.stubGlobal("fetch", request);
  const props = { selection: { media_type: "tv" as const, id: 42 }, viewerId: id,
    onClose: vi.fn(), onOpenTitle: vi.fn(), onSaved: vi.fn() };
  const view = render(<TitleDetails {...props} token="old-token" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add to watchlist" }));
  view.rerender(<TitleDetails {...props} token="renewed-token" />);
  await waitFor(() => expect(request.mock.calls.some(([input, init]) => String(input).includes("/saved-titles?")
    && new Headers(init?.headers).get("Authorization") === "Bearer renewed-token")).toBe(true));
  persisted = true;
  await act(async () => finish(Response.json({ id: "saved" }, { status: 201 })));
  expect((await screen.findByRole("combobox", { name: "Viewing status" }) as HTMLSelectElement).value).toBe("watchlist");
  expect(screen.queryByRole("button", { name: "Checking library…" })).toBeNull();
  expect(props.onSaved).toHaveBeenCalledOnce();
});

it("reuses public metadata already loaded by another title surface", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/api/catalog/tv/42")
    ? Response.json(title)
    : Response.json({ items: [] }));
  vi.stubGlobal("fetch", fetchMock);
  await cachedCatalog("/api/catalog/tv/42");
  render(<TitleDetails selection={{ media_type: "tv", id: 42 }} token={null}
    onClose={vi.fn()} onOpenTitle={vi.fn()} />);
  await screen.findByRole("heading", { name: "Severance" });
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/catalog/tv/42"))).toHaveLength(1);
});

it("reuses season data already loaded by episode progress", async () => {
  const seasonPath = "/api/catalog/tv/42/seasons/1";
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).endsWith(seasonPath)) return Response.json({ episodes: [{ episode_number: 1, name: "Pilot" }] });
    if (String(input).endsWith("/api/catalog/tv/42")) return Response.json({
      ...title, seasons: [{ season_number: 1, name: "Season 1", episode_count: 1 }],
    });
    return Response.json({ items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  await cachedCatalog(seasonPath);
  render(<TitleDetails selection={{ media_type: "tv", id: 42 }} token={null}
    onClose={vi.fn()} onOpenTitle={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Season 1 (1)", pressed: false }));
  await screen.findByText("Pilot");
  expect(screen.getByRole("button", { name: "Season 1 (1)", pressed: true })).toBeTruthy();
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith(seasonPath))).toHaveLength(1);
});

it("retries a failed season request while keeping the title and selected season open", async () => {
  let seasonReads = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/api/catalog/tv/42/seasons/2")) {
      if (++seasonReads === 1) return Response.json({}, { status: 503 });
      return Response.json({ episodes: [{ episode_number: 1, name: "Season premiere" }] });
    }
    if (path.endsWith("/api/catalog/tv/42")) return Response.json({
      ...title, seasons: [{ season_number: 2, name: "Season 2", episode_count: 1 }],
    });
    return Response.json({ items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<TitleDetails selection={{ media_type: "tv", id: 42 }} token={null}
    onClose={vi.fn()} onOpenTitle={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Season 2 (1)" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry season episodes" }));
  await screen.findByText("Season premiere");
  expect(screen.getByRole("heading", { name: "Severance" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Season 2 (1)", pressed: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry season episodes" })).toBeNull();
  expect(seasonReads).toBe(2);
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/catalog/tv/42"))).toHaveLength(1);
});

it("shows the wake-up state and retries a shared title without losing the link", async () => {
  vi.useFakeTimers();
  let finishFirst!: (response: Response) => void;
  let titleReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/catalog/tv/42") {
      if (++titleReads === 1) return new Promise<Response>(resolve => { finishFirst = resolve; });
      return Response.json(title);
    }
    return Response.json({ items: [] });
  }));
  window.history.replaceState(null, "", "/#/title/tv/42");
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", null));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("Loading title details…");
  act(() => vi.advanceTimersByTime(4_000));
  expect(dialog.textContent).toContain("Waking up the server…");
  await act(async () => finishFirst(Response.json({}, { status: 503 })));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(screen.getByRole("heading", { name: "Severance" })).toBeTruthy();
  expect(window.location.hash).toBe("#/title/tv/42");
  expect(titleReads).toBe(2);
});

async function visit(page: string) {
  await act(async () => {
    window.history.replaceState(null, "", `/#/${page}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

it("shows movie director portraits above the cast", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    ...title, media_type: "movie",
    directors: [{ id: 8, name: "A Director", profile_path: "/director.jpg" }],
    cast: [{ id: 7, name: "An Actor", characters: [] }],
  })));
  render(<TitleDetails selection={{ media_type: "movie", id: title.id }} token={null}
    onClose={vi.fn()} onOpenTitle={vi.fn()} />);
  const directedBy = await screen.findByRole("heading", { name: "Directed by" });
  const cast = screen.getByRole("heading", { name: "Cast" });
  expect(directedBy.parentElement?.nextElementSibling).toBe(cast.parentElement);
  expect(directedBy.parentElement?.querySelector("img")?.getAttribute("src")).toContain("/w185/director.jpg");
  expect(screen.getByText("A Director")).toBeTruthy();
});

it.each([
  { mediaType: "tv", field: "creators", role: "creator", label: "creator credits" },
  { mediaType: "movie", field: "directors", role: "director", label: "directing credits" },
] as const)("opens the shared profile with $label from a $mediaType title", async ({ mediaType, field, role, label }) => {
  const person = { id: 8, name: "A Person" };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/credits")) {
      return Response.json({ items: [{ ...title, id: 43, name: "Another title", characters: [] }] });
    }
    if (url.pathname.endsWith("/people/8")) return Response.json(person);
    return Response.json({ ...title, media_type: mediaType, [field]: [person] });
  });
  vi.stubGlobal("fetch", fetchMock);
  const onOpenTitle = vi.fn();
  render(<TitleDetails selection={{ media_type: mediaType, id: title.id }} token={null}
    onClose={vi.fn()} onOpenTitle={onOpenTitle} />);
  fireEvent.click(await screen.findByRole("button", { name: person.name }));
  await screen.findByRole("dialog", { name: `${person.name} ${label}` });
  const credits = await screen.findAllByRole("button", { name: /Another title/ });
  expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith(`/people/8/credits?role=${role}`))).toBe(true);
  fireEvent.click(credits[0]);
  expect(onOpenTitle).toHaveBeenCalledWith("tv", 43);
});

it("opens an actor's other credits and navigates to a credited title", async () => {
  const actor = { id: 7, name: "Adam Scott", profile_path: null, characters: ["Mark Scout"] };
  const movie = { ...title, media_type: "movie", name: "A movie", characters: ["Alex"] };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => (
    String(input).endsWith("/people/7/credits")
      ? Response.json({ items: [{ ...title, characters: actor.characters }, movie] })
      : Response.json({ ...title, cast: [actor] })
  )));
  const openTitle = vi.fn();
  render(<TitleDetails selection={{ media_type: "tv", id: title.id }} token={null}
    onClose={vi.fn()} onOpenTitle={openTitle} />);
  fireEvent.click(await screen.findByRole("button", { name: /Adam Scott/ }));
  await screen.findByRole("dialog", { name: "Adam Scott acting credits" });
  expect(screen.queryByRole("button", { name: /^Severance/ })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: /A movie.*2022.*Alex/ }));
  expect(openTitle).toHaveBeenCalledWith("movie", title.id);
  expect(screen.queryByRole("dialog", { name: "Adam Scott acting credits" })).toBeNull();
});

it("loads an actor profile and persists the favorite toggle across panel visits", async () => {
  const actor = { id: 7, name: "Adam Scott" };
  let favorited = false;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me/favorite-people/7") {
      if (options?.method === "PUT") favorited = true;
      if (options?.method === "DELETE") {
        favorited = false;
        return new Response(null, { status: 204 });
      }
      return Response.json({ favorited });
    }
    if (path.endsWith("/credits")) return Response.json({ items: [] });
    return Response.json({ ...actor, biography: "An actor and producer.", place_of_birth: "Santa Cruz" });
  }));
  const panel = <ActorCredits actor={actor} token="token" onClose={vi.fn()} onOpenTitle={vi.fn()} />;
  const first = render(panel);
  await screen.findByText("An actor and producer.");
  await waitFor(() => expect((screen.getByRole("button", { name: "Favorite" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Favorite" }));
  await screen.findByRole("button", { name: "Favorited", pressed: true });
  first.unmount();
  render(panel);
  fireEvent.click(await screen.findByRole("button", { name: "Favorited", pressed: true }));
  await screen.findByRole("button", { name: "Favorite", pressed: false });
  expect(favorited).toBe(false);
});

it.each([false, true])("scopes a pending people favorite to its panel across token refresh or close (%s)", async closePanel => {
  let finish!: (response: Response) => void;
  let favorited = false;
  const request = vi.fn((input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me/favorite-people/7") {
      if (options?.method === "PUT") return new Promise<Response>(resolve => {
        finish = response => { favorited = true; resolve(response); };
      });
      return Promise.resolve(Response.json({ favorited }));
    }
    return Promise.resolve(Response.json(path.endsWith("/credits") ? { items: [] } : { id: 7, name: "Adam Scott" }));
  });
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  const panel = (token: string) => <ActorCredits actor={{ id: 7, name: "Adam Scott" }} token={token}
    onClose={vi.fn()} onOpenTitle={vi.fn()} onFavoriteChange={changed} />;
  const view = render(panel("old-token"));
  const favorite = await screen.findByRole("button", { name: "Favorite" });
  await waitFor(() => expect((favorite as HTMLButtonElement).disabled).toBe(false));
  favorite.focus();
  act(() => { favorite.click(); favorite.click(); });
  expect(request.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
  expect(document.activeElement).toBe(favorite);
  if (closePanel) view.unmount();
  else {
    view.rerender(panel("new-token"));
    await waitFor(() => expect(request.mock.calls.some(([, options]) =>
      !options?.method && new Headers(options?.headers).get("Authorization") === "Bearer new-token")).toBe(true));
  }
  await act(async () => finish(new Response(null, { status: 204 })));
  if (closePanel) expect(changed).not.toHaveBeenCalled();
  else {
    const favoritedButton = await screen.findByRole("button", { name: "Favorited", pressed: true });
    expect(changed).toHaveBeenCalledOnce();
    expect((favoritedButton as HTMLButtonElement).disabled).toBe(false);
  }
});

it("loads Continue watching on Home and waits to fetch Activity until it opens", async () => {
  let resolveTrending!: (response: Response) => void;
  let resolveLibrary!: (response: Response) => void;
  let resolveFeed!: (response: Response) => void;
  const trending = new Promise<Response>(resolve => { resolveTrending = resolve; });
  const library = new Promise<Response>(resolve => { resolveLibrary = resolve; });
  const feed = new Promise<Response>(resolve => { resolveFeed = resolve; });
  const order: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/catalog/trending") return trending;
    if (path === "/api/me/saved-titles") { order.push("library"); return library; }
    if (path === "/api/feed") { order.push("feed"); return feed; }
    if (path === `/api/profiles/${id}/posts`) order.push("profile");
    if (path.endsWith("/setup")) return Response.json({ setup_complete: true });
    if (path === "/api/me/profile") return Response.json(profile);
    return Response.json({ items: [], streaming_services: [], next_offset: null });
  }));
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", { access_token: "token", user: { id } } as Session));
  await screen.findByRole("heading", { name: "Home" });
  await waitFor(() => expect(order).toEqual(["library"]));
  await act(async () => resolveTrending(Response.json({ items: [{ ...title, backdrop_path: "/hero.jpg" }] })));
  await act(async () => resolveLibrary(Response.json({ items: [] })));
  expect(order).toEqual(["library"]);
  fireEvent.click(screen.getByRole("button", { name: "Activity", exact: true }));
  await screen.findByRole("heading", { name: "Activity" });
  await act(async () => resolveFeed(Response.json({ items: [post], next_offset: null })));
  await screen.findByRole("button", { name: "Open Severance details" });
  expect(order).toEqual(["library", "feed"]);
});

it("keeps Continue watching cards visible when refreshing the list fails", async () => {
  const library = createLibraryCache("token");
  let listReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me/saved-titles") {
      if (++listReads === 2) return Response.json({}, { status: 503 });
      return Response.json({ items: listReads === 1
        ? [{ id: "saved-show", media_type: "tv", tmdb_id: 42, status: "watching" }]
        : [] });
    }
    if (path === "/api/catalog/tv/42") return Response.json(title);
    return Response.json({ items: [], last_watched: null, next_offset: null });
  }));
  const props = {
    token: "token", library, progressVersion: 0, onStreamingChange: vi.fn(), onOpenTitle: vi.fn(),
    onOpenLibrary: vi.fn(), onOpenTastes: vi.fn(), onSignIn: vi.fn(), onProgressChange: vi.fn(),
  };
  const view = render(<Home {...props} libraryVersion={0} />);
  await screen.findByRole("article", { name: "Severance" });
  library.invalidate();
  view.rerender(<Home {...props} libraryVersion={1} />);
  const retry = await screen.findByRole("button", { name: "Retry in-progress shows" });
  expect(screen.getByRole("article", { name: "Severance" })).toBeTruthy();
  fireEvent.click(retry);
  await screen.findByText(/Set a show to Watching/);
  expect(screen.queryByRole("article", { name: "Severance" })).toBeNull();
  expect(listReads).toBe(3);
});

it("recovers a Continue watching card after its show details request fails", async () => {
  let titleReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me/setup") return Response.json({ setup_complete: true });
    if (path === "/api/me/profile") return Response.json(profile);
    if (path === "/api/me/saved-titles") return Response.json({
      items: [{ id: "saved-show", media_type: "tv", tmdb_id: 42, status: "watching" }],
    });
    if (path === "/api/me/saved-titles/saved-show/episodes") return Response.json({ items: [], last_watched: null });
    if (path === "/api/catalog/tv/42") {
      if (++titleReads === 1) return Response.json({}, { status: 503 });
      return Response.json({ ...title, seasons: [{ season_number: 1, name: "Season 1", episode_count: 1 }] });
    }
    if (path === "/api/catalog/tv/42/seasons/1") return Response.json({ episodes: [{ episode_number: 1, name: "Pilot" }] });
    return Response.json({ items: [], streaming_services: [], next_offset: null });
  }));
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", { access_token: "token", user: { id } } as Session));
  fireEvent.click(await screen.findByRole("button", { name: "Retry show details" }));
  await screen.findByText("Next: S1 E1 · Pilot");
  expect(screen.getByRole("article", { name: "Severance" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Mark next episode watched" })).toBeTruthy();
  expect(titleReads).toBe(2);
});

it("defaults Home to saved services, preserves the viewer's choice, and refreshes picks when tastes change", async () => {
  let preferences = { favorite_genres: [], streaming_services: ["Netflix"] };
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/me/setup") return Response.json({ setup_complete: true });
    if (url.pathname === "/api/me/profile") return Response.json(profile);
    if (url.pathname === "/api/catalog/streaming-services") return Response.json({ items: ["Netflix", "Max"] });
    if (url.pathname === "/api/me/preferences") {
      if (init?.method === "PUT") preferences = JSON.parse(String(init.body));
      return Response.json(preferences);
    }
    if (url.pathname === "/api/me/recommendations") {
      const mode = url.searchParams.get("streaming_only") === "true" ? "Streaming" : "Unfiltered";
      const result = `${mode} ${preferences.streaming_services.includes("Max") ? "updated" : "original"}`;
      requests.push(result);
      return Response.json({ basis: "popular", items: [{ ...title, name: result }] });
    }
    return Response.json({ items: [], next_offset: null });
  }));

  window.history.replaceState(null, "", "/#/discover");
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", { access_token: "token", user: { id } } as Session));
  await screen.findByText("Streaming original");
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: true }));
  await screen.findByText("Unfiltered original");

  await visit("profile/me/tastes");
  await screen.findByRole("button", { name: "Save preferences" });
  await visit("home");
  await screen.findByText("Unfiltered original");
  expect(requests).toEqual(["Streaming original", "Unfiltered original"]);

  await visit("profile/me/settings/recommendations");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Max" }));
  fireEvent.click(screen.getByRole("button", { name: "Save preferences" }));
  await screen.findByText("Preferences saved.");
  await visit("home");
  await screen.findByText("Unfiltered updated");
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));
  await screen.findByText("Streaming updated");
  expect(requests).toEqual(["Streaming original", "Unfiltered original", "Unfiltered updated", "Streaming updated"]);
});

it("reuses fresh Discover results after following another account", async () => {
  const other = { ...profile, id: "22222222-2222-4222-8222-222222222222", display_name: "Alex", handle: "alex" };
  let followed = false;
  let recommendationRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me/setup") return Response.json({ setup_complete: true });
    if (path === "/api/me/profile") return Response.json(profile);
    if (path === `/api/profiles/${other.id}`) return Response.json({ ...other, viewer_follows: followed });
    if (path === `/api/profiles/${other.id}/follow` && init?.method === "PUT") {
      followed = true;
      return new Response(null, { status: 204 });
    }
    if (path === "/api/me/recommendations") {
      recommendationRequests += 1;
      return Response.json({ basis: "popular", items: [title] });
    }
    return Response.json({ items: [], next_offset: null });
  }));

  window.history.replaceState(null, "", "/#/discover");
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", { access_token: "token", user: { id } } as Session));
  await screen.findByText("Severance");
  await visit(`profile/${other.id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Follow", exact: true }));
  await screen.findByRole("button", { name: "Unfollow" });
  await visit("discover");
  await screen.findByText("Severance");
  expect(recommendationRequests).toBe(1);
});

it.each(["feed", "profile/me"])("refreshes Discover after deleting a review from %s", async route => {
  let deleted = false;
  let recommendationRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me/setup") return Response.json({ setup_complete: true });
    if (path === "/api/me/profile") return Response.json(profile);
    if (path === "/api/feed" || path === `/api/profiles/${id}/posts`) {
      return Response.json({ items: deleted ? [] : [post], next_offset: null });
    }
    if (path === "/api/posts/post" && init?.method === "DELETE") {
      deleted = true;
      return new Response(null, { status: 204 });
    }
    if (path === "/api/me/recommendations") {
      recommendationRequests += 1;
      return Response.json({ basis: "popular", items: deleted ? [title] : [{ ...title, id: 43, name: "Another show" }] });
    }
    return Response.json({ items: [], next_offset: null });
  }));

  window.history.replaceState(null, "", "/#/discover");
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", { access_token: "token", user: { id } } as Session));
  await screen.findByText("Another show");
  await visit(route);
  fireEvent.click(await screen.findByText("Review actions"));
  fireEvent.click(await screen.findByRole("button", { name: "Delete", exact: true }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete post" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open Severance details" })).toBeNull());
  await visit("discover");
  await screen.findByText("Severance");
  expect(recommendationRequests).toBe(2);
});

it("refreshes Discover when a recommendation is saved from its details", async () => {
  let saved = false;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/me/setup") return Response.json({ setup_complete: true });
    if (path === "/api/me/profile") return Response.json(profile);
    if (path === "/api/me/preferences") return Response.json({ streaming_services: [] });
    if (path === "/api/me/recommendations") {
      return Response.json({ basis: "genres", items: saved ? [{ ...title, id: 43, name: "Another title" }] : [title] });
    }
    if (path === "/api/catalog/tv/42") return Response.json(title);
    if (path === "/api/me/saved-titles" && init?.method === "POST") {
      saved = true;
      return Response.json({ id: "saved" }, { status: 201 });
    }
    return Response.json({ items: [], next_offset: null });
  }));
  window.history.replaceState(null, "", "/#/discover");
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", { access_token: "token", user: { id } } as Session));

  fireEvent.click(await screen.findByRole("button", { name: /^Severance TV show/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Add to watchlist" }));
  await screen.findByText("Added to your watchlist.");
  fireEvent.click(screen.getByRole("button", { name: "Close Severance details" }));
  expect(await screen.findByRole("button", { name: /^Another title TV show/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Severance TV show/ })).toBeNull();
});

it.each(["library", "feed", "profile/me"])("opens title details over %s without changing tabs", async route => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    const body = path.endsWith("/setup") ? { setup_complete: true }
      : path.endsWith("/follow-requests") || path === "/api/profiles" ? { items: [], next_offset: null }
      : path === "/api/me/saved-titles" ? { items: [{ id: "saved", media_type: "tv", tmdb_id: 42, status: "watchlist" }], next_offset: null }
      : path.endsWith("/episodes") ? { items: [], last_watched: null }
      : path.startsWith("/api/catalog/") ? title
      : path === "/api/feed" || path.endsWith("/posts") ? { items: [post], next_offset: null }
      : profile;
    return new Response(JSON.stringify(body));
  });
  vi.stubGlobal("fetch", fetchMock);
  window.history.replaceState(null, "", `/#/${route}`);
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", { access_token: "token", user: { id } } as Session));
  if (route === "library") {
    fireEvent.click(await screen.findByRole("button", { name: "Watchlist", exact: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Severance", exact: true }));
  } else fireEvent.click(await screen.findByRole("button", { name: "Open Severance details" }));
  await screen.findByRole("dialog", { name: "Severance details" });
  expect(window.location.hash).toBe(`#/${route}`);
  fireEvent.click(screen.getByRole("button", { name: "Close Severance details" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.location.hash).toBe(`#/${route}`);
  if (route === "library") {
    expect(screen.getByRole("button", { name: "Watchlist", exact: true, pressed: true })).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([input]) => {
      const url = new URL(String(input), "http://localhost");
      return url.pathname === "/api/me/saved-titles" && url.searchParams.get("status") === "watchlist";
    })).toHaveLength(1);
  }
});
