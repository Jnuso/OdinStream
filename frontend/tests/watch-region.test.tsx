// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import TitlePage from "../src/pages/TitlePage";
import { clearCatalogCache } from "../src/data/catalogCache";

const us = { region: "US", link: "https://www.themoviedb.org/movie/603/watch?locale=US", flatrate: ["Netflix"], rent: [], buy: [],
  available_regions: ["GB", "US"] };
const gb = { region: "GB", link: "https://www.themoviedb.org/movie/603/watch?locale=GB", flatrate: [], rent: ["Apple TV"], buy: [],
  available_regions: ["GB", "US"] };
const title = { id: 603, media_type: "movie", name: "The Matrix", poster_path: null, release_date: "1999-03-31", overview: "",
  genres: [], seasons: [], runtime: 136 };
const json = (body: unknown) => new Response(JSON.stringify(body));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  window.localStorage.clear();
});
afterEach(() => { clearCatalogCache(); cleanup(); vi.unstubAllGlobals(); });

function stubCatalog() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const region = url.searchParams.get("region") ?? "US";
    const availability = region === "GB" ? gb : { ...us, region, flatrate: region === "US" ? us.flatrate : [], link: region === "US" ? us.link : null };
    if (url.pathname.endsWith("/availability")) return json(availability);
    return json({ ...title, availability });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const open = () => render(<TitlePage selection={{ media_type: "movie", id: 603 }} token={null} onClose={() => {}} />);

it("defaults to the United States and switches countries", async () => {
  const fetchMock = stubCatalog();
  open();
  expect(await screen.findByText("Netflix")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Where to watch in United States" })).toBeTruthy();
  const select = screen.getByLabelText("Country") as HTMLSelectElement;
  expect(select.value).toBe("US");
  expect([...select.options].map(option => option.value)).toEqual(["GB", "US"]);

  fireEvent.change(select, { target: { value: "GB" } });
  expect(await screen.findByText("Apple TV")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Where to watch in United Kingdom" })).toBeTruthy();
  expect(screen.queryByText("Netflix")).toBeNull();
  expect(screen.getByRole("link", { name: "View watch options on TMDB" }).getAttribute("href")).toContain("locale=GB");
  expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/catalog\/movie\/603$/);
  expect(String(fetchMock.mock.calls.at(-1)![0])).toContain("/api/catalog/movie/603/availability?region=GB");
  expect(window.localStorage.getItem("odinstream.watchRegion")).toBe("GB");
});

it("remembers the chosen country and shows the missing-data message", async () => {
  window.localStorage.setItem("odinstream.watchRegion", "FR");
  const fetchMock = stubCatalog();
  open();
  expect(await screen.findByText("Availability information is not available for this country.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Where to watch in France" })).toBeTruthy();
  expect(String(fetchMock.mock.calls[0][0])).toContain("/api/catalog/movie/603?region=FR");
});

it("shows a theatrical release date and switches to the other country's now-playing status", async () => {
  const upcoming = { ...us, link: null, flatrate: [], theatrical: { status: "upcoming", release_date: "2026-12-18" } };
  const nowPlaying = { ...gb, theatrical: { status: "in_theaters" } };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("/availability?")
    ? json(nowPlaying)
    : json({ ...title, availability: upcoming })));
  open();
  expect(await screen.findByText("In theaters December 18, 2026")).toBeTruthy();
  expect(screen.queryByText("Availability information is not available for this country.")).toBeNull();

  fireEvent.change(screen.getByLabelText("Country"), { target: { value: "GB" } });
  expect(await screen.findByText("Currently in theaters")).toBeTruthy();
  expect(screen.getByText("Apple TV")).toBeTruthy();
  expect(screen.queryByText("In theaters December 18, 2026")).toBeNull();
});

it("offers a retry when watch options for another country fail", async () => {
  const fetchMock = stubCatalog();
  open();
  await screen.findByText("Netflix");
  fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: "catalog_unavailable", message: "Catalog is offline." }), { status: 503 }));
  fireEvent.change(screen.getByLabelText("Country"), { target: { value: "GB" } });
  expect(await screen.findByText("Catalog is offline.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry watch options" }));
  await waitFor(() => expect(screen.getByText("Apple TV")).toBeTruthy());
});
