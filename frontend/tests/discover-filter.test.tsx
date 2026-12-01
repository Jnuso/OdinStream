// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CatalogSearch from "../src/components/CatalogSearch";
import Discover from "../src/components/Discover";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("reuses fresh picks when the viewer switches back to either filter mode", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const name = url.searchParams.has("streaming_only") ? "Subscription pick" : "Any recommendation";
    return new Response(JSON.stringify({
      items: [{ id: 1, media_type: "tv", name, release_date: null, poster_path: null }],
      basis: url.searchParams.has("streaming_only") ? "popular" : "genres",
    }));
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<Discover token="token" />);
  await screen.findByText("Any recommendation");
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));
  await screen.findByText("Subscription pick");
  expect(screen.getByRole("heading", { name: "On your streaming services" })).toBeTruthy();
  expect(screen.queryByText("Any recommendation")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: On" }));
  await screen.findByText("Any recommendation");
  expect(screen.queryByText("Subscription pick")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));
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
  render(<Discover token="token" />);
  await screen.findByText("Any recommendation");
  const filter = screen.getByRole("button", { name: "Filter by my streaming services: Off" });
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
  const view = render(<Discover token="first" version={0} />);
  await screen.findByText("All Bearer first 1");
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));
  await screen.findByText("Streaming Bearer first 1");

  generation = 2;
  view.rerender(<Discover token="first" version={1} />);
  expect(screen.queryByText("Streaming Bearer first 1")).toBeNull();
  await screen.findByText("Streaming Bearer first 2");
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: On" }));
  await screen.findByText("All Bearer first 2");

  view.rerender(<Discover token="second" version={1} />);
  expect(screen.queryByText("All Bearer first 2")).toBeNull();
  await screen.findByText("All Bearer second 2");
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));
  await screen.findByText("Streaming Bearer second 2");
  expect(fetchMock).toHaveBeenCalledTimes(6);
});

it("offers account settings when the viewer has no saved streaming services", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("streaming_only=true")
    ? Response.json({ error: "no_streaming_services", message: "Choose streaming services in Account before filtering." }, { status: 422 })
    : picks("Any recommendation")));
  const openAccount = vi.fn();
  render(<Discover token="token" onOpenAccount={openAccount} />);
  await screen.findByText("Any recommendation");
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Choose streaming services in Account");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Manage streaming services" }));
  expect(openAccount).toHaveBeenCalledOnce();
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
  render(<Discover token="token" />);
  await screen.findByText("Any recommendation");
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Streaming availability is unavailable.");
  expect(screen.getByRole("button", { name: "Show all picks" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Subscription pick");
  expect(screen.getByRole("button", { name: "Filter by my streaming services: On" }).getAttribute("aria-pressed")).toBe("true");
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
  render(<Discover token="token" streamingOnly />);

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
  render(<Discover token="token" streamingOnly />);

  await screen.findByText("Verified pick");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await screen.findByRole("button", { name: "Manage streaming services" });
  expect(screen.queryByText("Verified pick")).toBeNull();
});

it("shows popular picks for an account with no favorites", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => picks("Trending title")));
  const onOpenTitle = vi.fn();
  render(<Discover token="token" onOpenTitle={onOpenTitle} />);

  expect(await screen.findByRole("heading", { name: "Popular picks" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Trending title/ }));
  expect(onOpenTitle).toHaveBeenCalledWith("movie", 1);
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
  render(<Discover token="token" />);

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
  render(<Discover token="token" />);

  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));
  await screen.findByText("Available title");
  await act(async () => { finishPending(picks("Stale title")); });
  expect(screen.queryByText("Stale title")).toBeNull();
  expect(screen.getByText("Available title")).toBeTruthy();
});

it("filters search using the signed-in user's saved services and keeps page navigation", async () => {
  const requests: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    requests.push(url.pathname + url.search);
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (url.pathname === "/api/me/recommendations") return json({ items: [], basis: "popular" });
    if (url.pathname === "/api/catalog/search") return json({ items: [{ id: 1, media_type: "tv", name: "Any title", release_date: null }], page: 1, total_pages: 2 });
    if (url.pathname === "/api/me/catalog/search") return json({ items: [{ id: 2, media_type: "tv", name: "Available title", release_date: null }], page: Number(url.searchParams.get("page")), total_pages: 2 });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<CatalogSearch token="token" onOpenTitle={vi.fn()} onOpenPerson={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Search catalog"), { target: { value: "show" } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  expect(await screen.findByText("Any title")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Filter by my streaming services: Off" }));
  expect(await screen.findByText("Available title")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await waitFor(() => expect(requests).toContain("/api/me/catalog/search?query=show&page=2"));
  expect(await screen.findByText(/Page 2 of 2/)).toBeTruthy();
});
