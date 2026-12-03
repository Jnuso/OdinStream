// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import TitleDetails from "../src/pages/TitlePage";
import ReviewComposer from "../src/components/ReviewComposer";
import type { ReviewEpisode, TitleSummary } from "../src/data/social";

const title = { id: 603, media_type: "movie", name: "The Matrix", poster_path: null, release_date: "1999-03-31", overview: "A classic.", genres: [], seasons: [], runtime: 136, availability: { flatrate: [], rent: [], buy: [], link: null } };
const post = { id: "post", tmdb_id: 603, media_type: "movie", title_name: "The Matrix", poster_path: null, release_date: "1999-03-31", rating: 4.5, review: "Still holds up.", created_at: "2026-11-19T12:00:00Z", updated_at: "2026-11-19T12:00:00Z", author: { id: "me", display_name: "Raif", handle: "Raif" } };
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function fixture(own: boolean, status: string | null = null, laterPage = false) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname;
    if (path === "/api/me/saved-titles") {
      if (init?.method === "POST") return new Response(JSON.stringify({ id: "saved-id", status: "watchlist" }), { status: 201 });
      if (laterPage && url.searchParams.get("offset") === "0") return new Response(JSON.stringify({ items: [], next_offset: 50 }));
      return new Response(JSON.stringify({ items: status ? [{ id: "saved-id", media_type: "movie", tmdb_id: 603, status }] : [], next_offset: null }));
    }
    if (path.endsWith("/saved-id")) return Response.json({ id: "saved-id", status: "watched" });
    return new Response(JSON.stringify(path.endsWith("/recommendations") ? { items: [title], basis: "genres" } : path.endsWith("/posts") ? { items: own ? [post] : [] } : title));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
it("opens a title review with the selected title", async () => {
  fixture(false); const review = vi.fn();
  render(<TitleDetails token="token" selection={{ media_type: "movie", id: 603 }} onClose={vi.fn()} onReview={review} />);
  await screen.findByText("No reviews yet. Share what you thought.");
  fireEvent.click(screen.getByRole("button", { name: "Write review" }));
  expect(review).toHaveBeenCalledWith(title);
});

it("recognizes a watchlisted title even on a later library page", async () => {
  const fetchMock = fixture(false, "watchlist", true);
  render(<TitleDetails token="token" selection={{ media_type: "movie", id: 603 }} onClose={vi.fn()} />);
  const status = await screen.findByRole("combobox", { name: "Viewing status" }) as HTMLSelectElement;
  expect(status.value).toBe("watchlist");
  expect(screen.queryByRole("button", { name: "Add to watchlist" })).toBeNull();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("offset=50"))).toBe(true);
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
});

it("updates the button immediately after adding a title", async () => {
  const fetchMock = fixture(false);
  render(<TitleDetails token="token" selection={{ media_type: "movie", id: 603 }} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add to watchlist" }));
  const status = await screen.findByRole("combobox", { name: "Viewing status" }) as HTMLSelectElement;
  expect(status.value).toBe("watchlist");
  fireEvent.change(status, { target: { value: "watched" } });
  await screen.findByText("Status changed to Watched.");
  expect(status.value).toBe("watched");
  expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/saved-id") && init?.method === "PATCH")).toBe(true);
  await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1));
});

it("shows the existing watched status without offering a duplicate save", async () => {
  fixture(false, "watched");
  render(<TitleDetails token="token" selection={{ media_type: "movie", id: 603 }} onClose={vi.fn()} />);
  const status = await screen.findByRole("combobox", { name: "Viewing status" }) as HTMLSelectElement;
  expect(status.value).toBe("watched");
  expect(screen.queryByRole("button", { name: "Add to watchlist" })).toBeNull();
});
it("offers to edit an existing review instead of creating a duplicate", async () => {
  fixture(true); const edit = vi.fn(); const review = vi.fn();
  render(<TitleDetails token="token" selection={{ media_type: "movie", id: 603 }} onClose={vi.fn()} onReview={review} onEdit={edit} viewerId="me" />);
  expect(await screen.findByText("Still holds up.")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Edit review" }));
  expect(edit).toHaveBeenCalledWith(post);
  expect(review).not.toHaveBeenCalled();
});

it("publishes a review for the selected episode and offers to edit it only there", async () => {
  const show = { ...title, id: 1396, media_type: "tv" as const, name: "A show",
    seasons: [{ season_number: 1, name: "Season 1", episode_count: 2 }] };
  const episode = { season_number: 1, episode_number: 1, name: "Pilot" };
  const episodePost = { ...post, id: "episode-post", tmdb_id: show.id, media_type: show.media_type,
    title_name: show.name, episode, review: "A memorable pilot." };
  let published = false;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    switch (pathname) {
      case "/api/catalog/tv/1396": return Response.json(show);
      case "/api/catalog/tv/1396/seasons/1":
        return Response.json({ episodes: [episode, { episode_number: 2, name: "Second episode" }] });
      case "/api/titles/tv/1396/seasons/1/episodes/1/posts":
        if (init?.method === "POST") {
          published = true;
          return Response.json(episodePost, { status: 201 });
        }
        return Response.json({ items: published ? [episodePost] : [] });
      case "/api/titles/tv/1396/posts":
      case "/api/titles/tv/1396/seasons/1/episodes/2/posts":
      case "/api/me/saved-titles":
        return Response.json({ items: [] });
      default: return Response.json({}, { status: 404 });
    }
  });
  vi.stubGlobal("fetch", fetchMock);
  const write = vi.fn<(title: TitleSummary, episode?: ReviewEpisode) => void>();
  const edit = vi.fn();
  const page = (version: number) => <TitleDetails token="token" viewerId="me" selection={{ media_type: "tv", id: show.id }}
    onClose={vi.fn()} onReview={write} onEdit={edit} reloadKey={version} />;
  const detail = render(page(0));
  fireEvent.click(await screen.findByRole("button", { name: "Season 1 (2)" }));
  fireEvent.click(await screen.findByRole("button", { name: /episode reviews for S1 E1/i }));
  fireEvent.click(await screen.findByRole("button", { name: "Write episode review" }));
  expect(write).toHaveBeenCalledWith(show, episode);

  const [initialTitle, initialEpisode] = write.mock.calls[0];
  const saved = vi.fn();
  const composer = render(<ReviewComposer token="token" initialTitle={initialTitle} initialEpisode={initialEpisode}
    onClose={vi.fn()} onSaved={saved} />);
  expect(screen.getByText("S1 E1 · Pilot")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "4.5 stars" }));
  fireEvent.change(screen.getByLabelText("Your review (optional)"), { target: { value: episodePost.review } });
  fireEvent.click(screen.getByRole("button", { name: /Publish review/ }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([url, init]) =>
    [String(url), JSON.parse(String(init?.body))])).toEqual([
      [expect.stringMatching(/\/api\/titles\/tv\/1396\/seasons\/1\/episodes\/1\/posts$/),
        { rating: 4.5, review: episodePost.review, spoiler: false }],
    ]);
  composer.unmount();
  detail.rerender(page(1));
  fireEvent.click(await screen.findByRole("button", { name: "Edit episode review" }));
  expect(edit).toHaveBeenCalledWith(episodePost);
  expect(screen.getByRole("button", { name: "Write review" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /episode reviews for S1 E2/i }));
  expect(await screen.findByRole("button", { name: "Write episode review" })).toBeTruthy();
  expect(screen.queryByText(episodePost.review)).toBeNull();
});
