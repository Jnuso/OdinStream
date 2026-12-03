// @vitest-environment jsdom
import { clearCatalogCache } from "../src/data/catalogCache";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ShowProgress from "../src/components/ShowProgress";

afterEach(() => { clearCatalogCache(); cleanup(); vi.unstubAllGlobals(); });
const entry = { id: "show", tmdb_id: 42, title: { seasons: [{ season_number: 1, name: "Season 1", episode_count: 3 }] } };

it.each(["PUT", "DELETE"])("invalidates cached progress without reading a closed page after episode %s completes", async method => {
  let finish!: (response: Response) => void;
  const watched = { season_number: 1, episode_number: 1 };
  const request = vi.fn((path: string, options?: RequestInit) => {
    if (options?.method) return new Promise<Response>(resolve => { finish = resolve; });
    return Promise.resolve(Response.json(path.includes("/api/catalog/")
      ? { episodes: [{ episode_number: 1, name: "Pilot" }] }
      : { items: method === "DELETE" ? [watched] : [], last_watched: method === "DELETE" ? watched : null }));
  });
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  const view = render(<ShowProgress entry={entry} token="token" expanded showNext={false} onActivityChange={changed} />);
  fireEvent.click(await screen.findByRole("button", { name: "Season 1", exact: true }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Pilot (E1)", exact: true }));
  expect(request.mock.calls.find(([, options]) => options?.method)?.[1]?.method).toBe(method);
  const callsBeforeUnmount = request.mock.calls.length;
  view.unmount();
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(changed).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(callsBeforeUnmount);
});

it("serializes synchronous quick-mark clicks before React updates the button", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn((path: string, options?: RequestInit) => options?.method === "PUT"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(Response.json(path.includes("/api/catalog/")
      ? { episodes: [{ episode_number: 1, name: "Pilot" }] }
      : { items: [], last_watched: null })));
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  render(<ShowProgress entry={entry} token="token" expanded={false} quickMark onActivityChange={changed}
    renderRow={(next, action) => <>{next}{action}</>} />);
  const mark = await screen.findByRole("button", { name: "Mark next episode watched" });
  act(() => { mark.click(); mark.click(); });
  expect(request.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(changed).toHaveBeenCalledOnce();
});

it("retries a failed next-episode lookup without reloading saved progress", async () => {
  let catalogReads = 0;
  let progressReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("/api/catalog/")) {
      if (++catalogReads === 1) return Response.json({}, { status: 503 });
      return Response.json({ episodes: [{ episode_number: 1, name: "Pilot" }] });
    }
    progressReads++;
    return Response.json({ items: [], last_watched: null });
  }));
  render(<ShowProgress entry={{ ...entry, tmdb_id: 44 }} token="token" expanded={false} quickMark
    renderRow={(next, action) => <>{next}{action}</>} />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry next episode" }));
  await screen.findByText("Next: S1 E1 · Pilot");
  expect(screen.queryByRole("button", { name: "Retry next episode" })).toBeNull();
  expect(screen.getByRole("button", { name: "Mark next episode watched" })).toBeTruthy();
  expect(progressReads).toBe(1);
  expect(catalogReads).toBe(2);
});

it("lets viewers remove saved episode progress when catalog metadata is unavailable", async () => {
  const record = { season_number: 1, episode_number: 3 };
  let watched = [record];
  const fetchMock = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.includes("/api/catalog/")) {
      return Response.json({ message: "Episode information could not be verified." }, { status: 502 });
    }
    if (options?.method === "DELETE") {
      watched = [];
      return new Response(null, { status: 204 });
    }
    return Response.json({ items: watched, last_watched: watched[0] ?? null });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<ShowProgress entry={entry} token="token" expanded />);
  await screen.findByText(/1 episode marked watched/);
  fireEvent.click(screen.getByRole("button", { name: "Season 1", exact: true }));
  await screen.findByRole("alert");
  const saved = screen.getByRole<HTMLInputElement>("checkbox", { name: /saved progress, details unavailable/ });
  expect(saved.checked).toBe(true);
  fireEvent.click(saved);
  await screen.findByText(/0 episodes marked watched/);
  expect(fetchMock.mock.calls.some(([path, options]) =>
    path.endsWith("/seasons/1/episodes/3") && options?.method === "DELETE")).toBe(true);
  expect(screen.queryByRole("checkbox", { name: /saved progress/ })).toBeNull();
});

it("targets the new season and hides the quick action for an unaired episode", async () => {
  const finale = { season_number: 1, episode_number: 3 };
  const premiere = { season_number: 2, episode_number: 1 };
  let latest = finale;
  const fetchMock = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.endsWith("/seasons/1")) return Response.json({ episodes: [{ episode_number: 3, name: "Finale" }] });
    if (path.endsWith("/seasons/2")) return Response.json({ episodes: [
      { episode_number: 1, name: "Premiere", air_date: "2000-01-01" },
      { episode_number: 2, name: "Coming soon", air_date: "9999-01-01" },
    ] });
    if (options?.method === "PUT") {
      latest = premiere;
      return new Response(null, { status: 204 });
    }
    return Response.json({ items: latest === premiere ? [finale, premiere] : [finale], last_watched: latest });
  });
  vi.stubGlobal("fetch", fetchMock);
  const twoSeasons = { ...entry, title: { seasons: [
    ...entry.title.seasons, { season_number: 2, name: "Season 2", episode_count: 2 },
  ] } };
  const card = { current: null as HTMLButtonElement | null };
  render(<ShowProgress entry={twoSeasons} token="token" expanded={false} quickMark quickFallback={card}
    renderRow={(next, action) => <><button ref={card}>Show details {next}</button>{action}</>} />);
  await screen.findByText("Next: S2 E1 · Premiere");
  const mark = screen.getByRole("button", { name: "Mark next episode watched" });
  mark.focus();
  fireEvent.click(mark);
  await screen.findByText("Next: S2 E2 · Coming soon");
  expect(screen.queryByRole("button", { name: "Mark next episode watched" })).toBeNull();
  expect(document.activeElement).toBe(card.current);
  expect(fetchMock.mock.calls.find(([, options]) => options?.method === "PUT")?.[0]).toMatch(/\/seasons\/2\/episodes\/1$/);
});

it("skips episodes already marked when the latest watch date is out of episode order", async () => {
  const latest = { season_number: 1, episode_number: 1 };
  const earlier = { season_number: 1, episode_number: 2 };
  const fetchMock = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.includes("/api/catalog/")) return Response.json({ episodes: [1, 2, 3].map(episode_number => ({ episode_number, name: `Chapter ${episode_number}` })) });
    if (options?.method === "PUT") return new Response(null, { status: 204 });
    return Response.json({ items: [latest, earlier], last_watched: latest });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<ShowProgress entry={entry} token="token" expanded={false} quickMark
    renderRow={(next, action) => <>{next}{action}</>} />);
  await screen.findByText("Next: S1 E3 · Chapter 3");
  fireEvent.click(screen.getByRole("button", { name: "Mark next episode watched" }));
  await waitFor(() => expect(fetchMock.mock.calls.find(([, options]) => options?.method === "PUT")?.[0]).toMatch(/\/episodes\/3$/));
});

it("retries reading progress without repeating a successful quick mark", async () => {
  let reads = 0;
  let writes = 0;
  const watched = { season_number: 1, episode_number: 1 };
  vi.stubGlobal("fetch", vi.fn(async (path: string, options?: RequestInit) => {
    if (path.includes("/api/catalog/")) return Response.json({ episodes: [
      { episode_number: 1, name: "Pilot" }, { episode_number: 2, name: "Second" },
    ] });
    if (options?.method === "PUT") { writes++; return new Response(null, { status: 204 }); }
    if (++reads === 2) return Response.json({}, { status: 503 });
    return Response.json({ items: writes ? [watched] : [], last_watched: writes ? watched : null });
  }));
  const card = { current: null as HTMLButtonElement | null };
  render(<ShowProgress entry={{ ...entry, tmdb_id: 43 }} token="token" expanded={false} quickMark quickFallback={card}
    renderRow={(next, action) => <><button ref={card}>Show details {next}</button>{action}</>} />);
  const mark = await screen.findByRole("button", { name: "Mark next episode watched" });
  mark.focus();
  fireEvent.click(mark);
  const retry = await screen.findByRole("button", { name: "Retry progress" });
  expect(document.activeElement).toBe(card.current);
  fireEvent.click(retry);
  expect(await screen.findByText("Next: S1 E2 · Second")).toBeTruthy();
  expect(writes).toBe(1);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("marks the episode from a collapsed card and advances to the next one", async () => {
  let finishMark!: () => void;
  const pending = new Promise<void>(resolve => { finishMark = resolve; });
  let watched: { season_number: number; episode_number: number } | null = null;
  const fetchMock = vi.fn(async (input: string, options?: RequestInit) => {
    if (input.includes("/api/catalog/")) return Response.json({ episodes: [{ episode_number: 1, name: "Pilot" }, { episode_number: 2, name: "Second" }] });
    if (options?.method === "PUT") {
      await pending;
      watched = { season_number: 1, episode_number: 1 };
      return new Response(null, { status: 204 });
    }
    return Response.json({ items: watched ? [watched] : [], last_watched: watched });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<ShowProgress entry={entry} token="token" expanded={false} quickMark
    renderRow={(next, action) => <>{next}{action}</>} />);
  const button = await screen.findByRole("button", { name: "Mark next episode watched" });
  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(fetchMock.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
  await act(async () => finishMark());
  expect(await screen.findByText("Next: S1 E2 · Second")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Marked S1 E1 watched.");
  expect(document.activeElement).toBe(button);
  expect(fetchMock.mock.calls.find(([, options]) => options?.method === "PUT")?.[0]).toMatch(/\/show\/seasons\/1\/episodes\/1$/);
});

it("shows next episode collapsed and updates a checkbox without clearing or reloading the list", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  let marked = false;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (init?.method === "PUT") { await pending; marked = true; return new Response(null, { status: 204 }); }
    if (path.includes("/api/catalog/")) return new Response(JSON.stringify({ episodes: [1, 2, 3].map(number => ({ episode_number: number, name: `Chapter ${number}` })) }));
    return new Response(JSON.stringify({ items: [{ season_number: 1, episode_number: 1 }, ...(marked ? [{ season_number: 1, episode_number: 2 }] : [])], last_watched: { season_number: 1, episode_number: marked ? 2 : 1 } }));
  });
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<ShowProgress entry={entry} token="token" expanded={false} />);
  expect(await screen.findByText("Next: S1 E2 · Chapter 2")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Episode progress" })).toBeNull();
  view.rerender(<ShowProgress entry={entry} token="token" expanded />);
  fireEvent.click(screen.getByRole("button", { name: "Season 1" }));
  const checkbox = await screen.findByRole("checkbox", { name: "Chapter 2 (E2)" }) as HTMLInputElement;
  fireEvent.click(checkbox);
  expect(checkbox.checked).toBe(true);
  expect(checkbox.disabled).toBe(false);
  expect(screen.getByText("Next: S1 E2 · Chapter 2")).toBeTruthy();
  expect(screen.queryByText("Loading episodes…")).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Chapter 3 (E3)" })).toBeTruthy();
  await act(async () => finish());
  await screen.findByText("Next: S1 E3 · Chapter 3");
  expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/catalog/"))).toHaveLength(1);
});

it("offers the first main-season episode for a show that has not been started", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).includes("/api/catalog/")
    ? { episodes: [{ episode_number: 1, name: "Pilot" }] }
    : { items: [], last_watched: null }))));
  render(<ShowProgress entry={entry} token="token" expanded={false} />);
  await waitFor(() => expect(screen.getByText("Next: S1 E1 · Pilot")).toBeTruthy());
});

it("keeps next-episode details inside the expanded progress for completed shows", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).includes("/api/catalog/")
    ? { episodes: [{ episode_number: 1, name: "Pilot" }] }
    : { items: [], last_watched: null }))));
  const completed = { ...entry, status: "completed" };
  const view = render(<ShowProgress entry={completed} token="token" expanded={false} />);
  expect(screen.queryByText(/Next:/)).toBeNull();
  view.rerender(<ShowProgress entry={completed} token="token" expanded />);
  expect(await screen.findByText(/Next: S1 E1 · Pilot/)).toBeTruthy();
});

it.each([
  ["Returning Series", "watching"],
  ["Ended", "completed"],
])("sets an appropriate status after marking the last listed episode of a %s", async (series_status, status) => {
  const episode = { season_number: 1, episode_number: 1 };
  let marked = false;
  const fetchMock = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.includes("/api/catalog/")) return Response.json({ episodes: [{ episode_number: 1, name: "Pilot" }] });
    if (options?.method === "PUT") marked = true;
    if (options?.method === "PUT" || options?.method === "PATCH") return new Response(null, { status: 204 });
    return Response.json({ items: marked ? [episode] : [], last_watched: marked ? episode : null });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<ShowProgress entry={{ ...entry, status: "watchlist", title: {
    series_status, seasons: [{ season_number: 1, name: "Season 1", episode_count: 1 }],
  } }} token="token" expanded={false} quickMark renderRow={(next, action) => <>{next}{action}</>} />);
  fireEvent.click(await screen.findByRole("button", { name: "Mark next episode watched" }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([path, options]) => path.endsWith("/saved-titles/show")
    && options?.method === "PATCH" && options.body === JSON.stringify({ status }))).toBe(true));
});
