// @vitest-environment jsdom
import { clearCatalogCache } from "../src/data/catalogCache";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    { id: "sixth", media_type: "tv", tmdb_id: 6, status: "paused" },
  ];
  const titles = ["Dune", "Severance", "Alien", "Lost", "Andor", "Fargo"];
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
    if (path.endsWith("/episodes")) return Response.json({ items: [], last_watched: null });
    if (path === "/api/me/saved-titles") {
      const status = url.searchParams.get("status");
      const items = status ? entries.filter(item => item.status === status) : entries;
      const offset = Number(url.searchParams.get("offset"));
      return Response.json({ items: items.slice(offset, offset + 2), next_offset: offset + 2 < items.length ? offset + 2 : null });
    }
    return Response.json({ name: titles[Number(path.split("/").at(-1)) - 1], poster_path: null, seasons: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function selectView(name: string) {
  fireEvent.click(screen.getByRole("button", { name, exact: true }));
}

it("opens All titles, paginates, and filters saved titles by status", async () => {
  const fetchMock = fixture();
  render(<Library token="token" />);
  await screen.findByText("Dune");
  await screen.findByText("Severance");
  expect(screen.getByRole("button", { name: "All titles", pressed: true })).toBeTruthy();
  expect(screen.getByText("2+ titles")).toBeTruthy();
  const loadMore = screen.getByRole<HTMLButtonElement>("button", { name: "Load more" });
  await waitFor(() => expect(loadMore.disabled).toBe(false));
  fireEvent.click(loadMore);
  await screen.findByText("Alien", undefined, { timeout: 5000 });
  await screen.findByText("Lost");
  expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("saved-titles?offset=2"))).toBe(true);
  selectView("Paused");
  await screen.findByText("Fargo");
  expect(screen.queryByText("Andor")).toBeNull();
  expect(screen.getByText("1 title")).toBeTruthy();
});

it("loads completed show progress only after expanding its checklist", async () => {
  const fetchMock = fixture();
  render(<Library token="token" />);
  selectView("Completed");
  await screen.findByText("Severance");
  const progressRequests = () => fetchMock.mock.calls.filter(([input]) =>
    String(input).endsWith("/api/me/saved-titles/second/episodes"),
  );
  expect(progressRequests()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Episode progress" }));
  await screen.findByText(/0 episodes marked watched/);
  expect(progressRequests()).toHaveLength(1);
});

it("requires confirmation before removing a saved title", async () => {
  const fetchMock = fixture();
  render(<Library token="token" />);
  selectView("Watchlist");
  await screen.findByText("Dune");
  const opener = screen.getByRole("button", { name: "Remove", exact: true });
  opener.focus();
  fireEvent.click(opener);
  expect(screen.getByRole("dialog", { name: "Remove saved title" })).toBeTruthy();
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(document.activeElement).toBe(cancel);
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(opener);
  expect(screen.getByText("Dune")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove", exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Remove title" }));
  await waitFor(() => expect(screen.queryByText("Dune")).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "My Library" }));
  expect(screen.getByRole("status").textContent).toBe("Removed Dune from your library.");
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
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
  const status = await screen.findByRole("combobox", { name: "Status for Dune" }) as HTMLSelectElement;
  status.focus();
  fireEvent.change(status, { target: { value: "watched" } });
  expect((await screen.findByRole("alert")).textContent).toContain("Could not save status");
  expect(status.value).toBe("watchlist");
  expect(document.activeElement).toBe(status);
  fireEvent.change(status, { target: { value: "watched" } });
  await screen.findByText("No titles marked watchlist");
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "My Library" }));
  selectView("Watched");
  await screen.findByText("Dune");
});

it("retains status-selector focus when the updated row stays in All titles", async () => {
  fixture();
  render(<Library token="token" />);
  const status = await screen.findByRole("combobox", { name: "Status for Dune" }) as HTMLSelectElement;
  status.focus();
  fireEvent.change(status, { target: { value: "watched" } });
  await waitFor(() => expect(status.value).toBe("watched"));
  expect(document.activeElement).toBe(status);
});
