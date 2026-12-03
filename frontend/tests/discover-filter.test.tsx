// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CatalogSearch from "../src/components/CatalogSearch";
import Picks from "../src/components/Picks";
import ProviderBadge from "../src/components/ProviderBadge";
import { clearCatalogCache } from "../src/data/catalogCache";

afterEach(() => { cleanup(); clearCatalogCache(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([
  { missing: "people", loadedName: "Example Movie", missingName: "Example Director" },
  { missing: "titles", loadedName: "Example Director", missingName: "Example Movie" },
])("recovers missing $missing after a second temporary failure", async ({ missing, loadedName, missingName }) => {
  let failedReads = 0;
  const request = vi.fn(async (path: string) => {
    const people = path.includes("/people/search");
    if (people === (missing === "people") && ++failedReads <= 2) {
      return Response.json({}, { status: 503 });
    }
    if (people) {
      return Response.json({ items: [{ id: 5, name: "Example Director" }], total_pages: 1 });
    }
    return Response.json({ items: [{ id: 4, name: "Example Movie", media_type: "movie" }], total_pages: 1 });
  });
  vi.stubGlobal("fetch", request);
  render(<CatalogSearch token={null} externalQuery="example" />);
  const retry = await screen.findByRole("button", { name: "Retry search results" });
  expect(screen.getByText(loadedName)).toBeTruthy();
  fireEvent.click(retry);
  const retryAgain = await screen.findByRole("button", { name: "Retry search results" });
  expect(screen.getByText(loadedName)).toBeTruthy();
  fireEvent.click(retryAgain);
  await screen.findByText(missingName);
  expect(screen.getByText(loadedName)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry search results" })).toBeNull();
  expect(failedReads).toBe(3);
  expect(request).toHaveBeenCalledTimes(4);
});

it("announces an empty search only after both sources finish successfully", async () => {
  let peopleAttempts = 0;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("/people/search") && ++peopleAttempts === 1) {
      return Response.json({}, { status: 503 });
    }
    return Response.json({ items: [], page: 1, total_pages: 1 });
  }));
  render(<CatalogSearch token={null} externalQuery="not found" />);
  const retry = await screen.findByRole("button", { name: "Retry search results" });
  expect(screen.queryByText("No results found. Try another search.")).toBeNull();
  fireEvent.click(retry);
  const empty = await screen.findByText("No results found. Try another search.");
  expect(empty.getAttribute("role")).toBe("status");
});

it("announces the result count and page when search results update", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    items: [{ id: 42, name: "Severance", media_type: "tv" }], page: 2, total_pages: 3,
  })));
  render(<CatalogSearch token={null} externalQuery="Severance" externalPage={2} externalFilter="tv" />);
  const count = await screen.findByText("1 result for “Severance”. Page 2 of 3.");
  expect(count.getAttribute("role")).toBe("status");
});

it("aborts both catalog requests when the external search changes", async () => {
  const request = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    if (String(input).includes("query=old")) {
      return new Promise<Response>((_, reject) => {
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
      });
    }
    return Response.json({ items: [], page: 1, total_pages: 1 });
  });
  vi.stubGlobal("fetch", request);
  const props = { token: null, onOpenTitle: vi.fn(), onOpenPerson: vi.fn() };
  const view = render(<CatalogSearch {...props} externalQuery="old" />);
  expect(request).toHaveBeenCalledTimes(2);
  const previous = request.mock.calls.map(([, options]) => options?.signal);
  view.rerender(<CatalogSearch {...props} externalQuery="new" />);
  expect(previous.every(signal => signal?.aborted)).toBe(true);
  await screen.findByRole("heading", { name: "Results for “new”" });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("loads streaming badges only for visible movie and TV search results", async () => {
  const callbacks: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { callbacks.push(callback); }
    observe() {}
    disconnect() {}
  });
  const request = vi.fn(async (path: string) => {
    if (path.includes("/movie/51/subscriptions")) return Response.json({ items: ["Netflix"] });
    if (path.includes("/tv/52/subscriptions")) return Response.json({ items: ["Hulu"] });
    return Response.json({ page: 1, total_pages: 1, items: [
      { id: 51, name: "A film", media_type: "movie" },
      { id: 52, name: "A show", media_type: "tv" },
      { id: 53, name: "A director", known_for_department: "Directing" },
    ] });
  });
  vi.stubGlobal("fetch", request);
  render(<CatalogSearch token={null} />);
  fireEvent.change(screen.getByLabelText("Search catalog"), { target: { value: "example" } });
  fireEvent.click(screen.getByRole("button", { name: "Search", exact: true }));
  await screen.findByRole("link", { name: /A director/ });
  await waitFor(() => expect(callbacks).toHaveLength(2));
  expect(request).toHaveBeenCalledTimes(1);
  act(() => callbacks.forEach(notify => notify([{ isIntersecting: true }])));
  await screen.findByRole("link", { name: /A film.*On Netflix/ });
  await screen.findByRole("link", { name: /A show.*On Hulu/ });
  expect(request).toHaveBeenCalledTimes(3);
});

it("shows cold-start feedback during a slow request and resets it when switching filters", async () => {
  vi.useFakeTimers();
  let finishStreaming!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((path: string) => path.includes("streaming_only=true")
    ? new Promise<Response>(resolve => { finishStreaming = resolve; })
    : new Promise<Response>(() => {})));
  render(<Picks token="token" />);
  expect(screen.getByRole("status", { name: "Loading picks…" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(4_000));
  expect(screen.getByRole("status", { name: "Waking up the server…" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));
  expect(screen.getByRole("status", { name: "Loading picks…" })).toBeTruthy();
  await act(async () => finishStreaming(picks("Streaming pick")));
  expect(screen.getByText("Streaming pick")).toBeTruthy();
  expect(screen.queryByRole("status", { name: "Waking up the server…" })).toBeNull();
});

it("loads availability when its poster becomes visible and ignores late results from a previous title", async () => {
  let notify!: (entries: { isIntersecting: boolean }[]) => void;
  let finishOld!: (response: Response) => void;
  const observe = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify) { notify = callback; }
    observe = observe;
    disconnect() {}
  });
  const fetchMock = vi.fn((path: string) => path.includes("/51/")
    ? new Promise<Response>(resolve => { finishOld = resolve; })
    : Promise.resolve(Response.json({ items: ["Hulu"] })));
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<span data-testid="poster"><ProviderBadge mediaType="tv" id={51} /></span>);
  expect(observe).toHaveBeenCalledWith(screen.getByTestId("poster"));
  act(() => notify([{ isIntersecting: false }]));
  expect(fetchMock).not.toHaveBeenCalled();
  act(() => notify([{ isIntersecting: true }]));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  view.rerender(<span data-testid="poster"><ProviderBadge mediaType="tv" id={52} /></span>);
  act(() => notify([{ isIntersecting: true }]));
  await screen.findByText("On Hulu", { selector: ".sr-only" });
  await act(async () => finishOld(Response.json({ items: ["Netflix"] })));
  expect(screen.queryByText("On Netflix", { selector: ".sr-only" })).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("reuses fresh picks when the viewer switches back to either filter mode", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const name = url.searchParams.has("streaming_only") ? "Subscription pick" : "Any recommendation";
    return new Response(JSON.stringify({
      items: [{ id: 1, media_type: "tv", name, release_date: null, poster_path: null,
        subscription_providers: url.searchParams.has("streaming_only") ? ["Netflix", "Hulu"] : undefined }],
      basis: url.searchParams.has("streaming_only") ? "popular" : "genres",
    }));
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<Picks token="token" />);
  await screen.findByText("Any recommendation");
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));
  await screen.findByText("Subscription pick");
  expect(screen.getByText("On Netflix +1")).toBeTruthy();
  expect(screen.getByRole("link", { name: /On Netflix, Hulu.*Subscription pick/ })).toBeTruthy();
  expect(screen.getByText("On your services")).toBeTruthy();
  expect(screen.queryByText("Any recommendation")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: true }));
  await screen.findByText("Any recommendation");
  expect(screen.queryByText("Subscription pick")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));
  await screen.findByText("Subscription pick");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

function picks(name: string, availabilityIncomplete?: true) {
  return new Response(JSON.stringify({
    items: [{ id: 1, media_type: "movie", name }],
    basis: "popular",
    availability_incomplete: availabilityIncomplete,
  }));
}

it("returns to all picks from a verified empty streaming list", async () => {
  const requests: boolean[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const filtered = String(input).includes("streaming_only=true");
    requests.push(filtered);
    return filtered ? Response.json({ items: [], basis: "popular" }) : picks("Any recommendation");
  }));
  render(<Picks token="token" />);
  await screen.findByText("Any recommendation");
  const filter = screen.getByRole("button", { name: "On my services", pressed: false });
  fireEvent.click(filter);

  await screen.findByRole("heading", { name: "No picks on your saved services" });
  expect(filter.getAttribute("aria-pressed")).toBe("true");
  expect(requests).toEqual([false, true]);
  fireEvent.click(screen.getByRole("button", { name: "Show all picks" }));

  expect(document.activeElement).toBe(filter);
  expect(filter.getAttribute("aria-pressed")).toBe("false");
  await screen.findByText("Any recommendation");
  expect(requests).toEqual([false, true]);
});

it("refreshes both cached lists after activity or an account change", async () => {
  let generation = 1;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const account = new Headers(options?.headers).get("Authorization");
    const mode = String(input).includes("streaming_only=true") ? "Streaming" : "All";
    return picks(`${mode} ${account} ${generation}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<Picks token="first" version={0} />);
  await screen.findByText("All Bearer first 1");
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));
  await screen.findByText("Streaming Bearer first 1");

  generation = 2;
  view.rerender(<Picks token="first" version={1} />);
  expect(screen.queryByText("Streaming Bearer first 1")).toBeNull();
  await screen.findByText("Streaming Bearer first 2");
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: true }));
  await screen.findByText("All Bearer first 2");

  view.rerender(<Picks token="second" version={1} />);
  expect(screen.queryByText("All Bearer first 2")).toBeNull();
  await screen.findByText("All Bearer second 2");
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));
  await screen.findByText("Streaming Bearer second 2");
  expect(fetchMock).toHaveBeenCalledTimes(6);
});

it("offers account settings when the viewer has no saved streaming services", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("streaming_only=true")
    ? Response.json({ error: "no_streaming_services", message: "Choose streaming services in Account before filtering." }, { status: 422 })
    : picks("Any recommendation")));
  render(<Picks token="token" />);
  await screen.findByText("Any recommendation");
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));

  expect((await screen.findByRole("alert")).textContent).toContain("Choose streaming services in Settings > Taste");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByRole("link", { name: "Edit taste" }).getAttribute("href")).toBe("#/profile/me/settings/taste");
  fireEvent.click(screen.getByRole("button", { name: "Show all picks" }));
  await screen.findByText("Any recommendation");
});

it("can retry an availability error with the service filter still on", async () => {
  let filteredRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (!String(input).includes("streaming_only=true")) return picks("Any recommendation");
    filteredRequests += 1;
    return filteredRequests === 1
      ? Response.json({ error: "recommendations_unavailable", message: "Streaming availability is unavailable." }, { status: 503 })
      : picks("Subscription pick");
  }));
  render(<Picks token="token" />);
  await screen.findByText("Any recommendation");
  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));

  expect((await screen.findByRole("alert")).textContent).toContain("Streaming availability is unavailable.");
  expect(screen.getByRole("button", { name: "Show all picks" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Subscription pick");
  expect(screen.getByRole("button", { name: "On my services", pressed: true }).getAttribute("aria-pressed")).toBe("true");
  expect(filteredRequests).toBe(2);
});

it("keeps verified streaming picks visible while retrying incomplete availability", async () => {
  let finishRetry!: (response: Response) => void;
  const pendingRetry = new Promise<Response>(resolve => { finishRetry = resolve; });
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(picks("Verified pick", true))
    .mockReturnValueOnce(pendingRetry)
    .mockImplementationOnce(async () => picks("Refreshed pick"));
  vi.stubGlobal("fetch", fetchMock);
  render(<Picks token="token" streamingOnly />);

  await screen.findByText("Verified pick");
  expect(screen.getByRole("status").textContent).toContain("Some streaming availability could not be checked.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByText("Verified pick")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("Checking for more picks");

  await act(async () => finishRetry(Response.json({ error: "recommendations_unavailable", message: "Streaming availability is unavailable." }, { status: 503 })));
  expect(screen.getByRole("alert").textContent).toContain("Streaming availability is unavailable.");
  expect(screen.getByText("Verified pick")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await screen.findByText("Refreshed pick");
  expect(screen.queryByText("Verified pick")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(fetchMock.mock.calls.map(([url]) => String(url).includes("streaming_only=true"))).toEqual([true, true, true]);
});

it("clears retained picks when a retry finds no configured streaming services", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(picks("Verified pick", true))
    .mockResolvedValueOnce(Response.json({
      error: "no_streaming_services", message: "Choose streaming services in Account before filtering.",
    }, { status: 422 })));
  render(<Picks token="token" streamingOnly />);

  await screen.findByText("Verified pick");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await screen.findByText("Choose streaming services in Settings > Taste before filtering.");
  expect(screen.queryByText("Verified pick")).toBeNull();
});

it("shows popular picks for an account with no favorites", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => picks("Trending title")));
  render(<Picks token="token" />);

  expect(await screen.findByText("Popular right now")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: /Trending title/ }));
  expect(window.location.hash).toBe("#/title/movie/1");
});

it("explains high ratings and viewing activity without implying they are favorites", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    items: [
      { id: 1, media_type: "movie", name: "First title", reason: "A rated movie", reason_type: "high_rating" },
      { id: 2, media_type: "tv", name: "Second title", reason: null, reason_type: "viewing_history" },
      { id: 3, media_type: "movie", name: "Third title", reason: null, reason_type: "watchlist" },
    ],
    basis: "favorites",
  })));
  render(<Picks token="token" />);

  expect(await screen.findByText(/because you rated A rated movie highly/)).toBeTruthy();
  expect(screen.getByText(/based on what you watched/)).toBeTruthy();
  expect(screen.getByText(/related to your watchlist/)).toBeTruthy();
});

it("ignores an earlier recommendation response after the filter changes", async () => {
  let finishPending!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finishPending = resolve; });
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).includes("streaming_only")
    ? Promise.resolve(picks("Available title"))
    : pending));
  render(<Picks token="token" />);

  fireEvent.click(screen.getByRole("button", { name: "On my services", pressed: false }));
  await screen.findByText("Available title");
  await act(async () => { finishPending(picks("Stale title")); });
  expect(screen.queryByText("Stale title")).toBeNull();
  expect(screen.getByText("Available title")).toBeTruthy();
});

it("filters search using the signed-in user's saved services and keeps page navigation", async () => {
  const requests: string[] = [];
  let pageTwoReads = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    requests.push(url.pathname + url.search);
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (url.pathname === "/api/me/recommendations") return json({ items: [], basis: "popular" });
    if (url.pathname === "/api/catalog/search") return json({ items: [{ id: 1, media_type: "tv", name: "Any title", release_date: null }], page: 1, total_pages: 2 });
    if (url.pathname === "/api/me/catalog/search" && url.searchParams.get("page") === "2" && ++pageTwoReads === 1) {
      return Response.json({}, { status: 503 });
    }
    if (url.pathname === "/api/me/catalog/search") return json({
      items: [{ id: 2, media_type: "tv", name: "Available title", release_date: null, subscription_providers: ["Netflix"] }],
      page: Number(url.searchParams.get("page")), total_pages: 2,
    });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<CatalogSearch token="token" />);
  fireEvent.change(screen.getByLabelText("Search catalog"), { target: { value: "show" } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  expect(await screen.findByText("Any title")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));
  expect(await screen.findByRole("link", { name: /Available title.*On Netflix/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await waitFor(() => expect(requests).toContain("/api/me/catalog/search?query=show&page=2"));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Page 2 of 2")).toBeTruthy();
  expect(pageTwoReads).toBe(2);
});
