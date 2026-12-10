// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Messages from "../src/components/Messages";
import { clearCatalogCache } from "../src/data/catalogCache";
import { hashToRoute, routeToHash } from "../src/data/routes";

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ben = { id: BEN, display_name: "Ben", handle: "ben" };
const message = (id: string, changes: Record<string, unknown> = {}) => ({
  id, sender_id: ME, from_me: true, body: "Hi", title: null, created_at: "2026-12-10T12:00:00Z", read_at: null, ...changes,
});
const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

type Handler = (url: URL, init: RequestInit) => Response | undefined;
function stubApi(handler: Handler) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "http://localhost");
    return handler(url, init) ?? json({ error: "not_found", message: `Unexpected ${url.pathname}` }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const calls = (fetchMock: ReturnType<typeof stubApi>, method: string, path: RegExp) =>
  fetchMock.mock.calls.filter(([input, init]) => (init?.method ?? "GET") === method && path.test(new URL(String(input), "http://localhost").pathname));

beforeEach(() => {
  window.location.hash = "#/messages";
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); clearCatalogCache(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("round-trips message routes with an optional title or episode to attach", () => {
  expect(hashToRoute("#/messages")).toEqual({ name: "community", tab: "messages", friend: undefined, attach: undefined });
  expect(hashToRoute(`#/messages/${BEN}`)).toMatchObject({ friend: BEN });
  const thread = `/messages/${BEN}?attach=tv:1396:2:3`;
  expect(routeToHash(hashToRoute(`#${thread}`))).toBe(`#/community${thread}`);
  expect(routeToHash(hashToRoute(`#/community${thread}`))).toBe(`#/community${thread}`);
  expect(hashToRoute("#/messages?attach=tv:1396:2:3")).toMatchObject({ attach: { mediaType: "tv", id: 1396, season: 2, episode: 3 } });
  expect(hashToRoute("#/messages?attach=movie:42")).toMatchObject({ attach: { mediaType: "movie", id: 42 } });
  expect(hashToRoute("#/messages?attach=movie:42:1:1")).toMatchObject({ attach: { mediaType: "movie", id: 42 } });
  expect(hashToRoute("#/messages?attach=person:1")).toMatchObject({ attach: undefined });
  expect(hashToRoute("#/messages/not-a-user")).toMatchObject({ friend: undefined });
  expect(routeToHash({ name: "community", tab: "messages", friend: BEN, attach: { mediaType: "tv", id: 1396, season: 2, episode: 3 } }))
    .toBe(`#/community/messages/${BEN}?attach=tv:1396:2:3`);
});

it("lists chats with previews and unread counts", async () => {
  stubApi(url => url.pathname === "/api/me/conversations" ? json({ next_offset: null, items: [
    { friend: ben, unread_count: 2, can_message: true,
      last_message: message("m1", { from_me: false, sender_id: BEN, body: null,
        title: { media_type: "tv", id: 1396, name: "Breaking Bad", poster_path: null, release_date: null,
          episode: { season_number: 2, episode_number: 3, name: "Bit by a Dead Bee" } } }) },
  ] }) : undefined);
  render(<Messages token="token" viewerId={ME} onRead={() => {}} />);
  const row = await screen.findByRole("link", { name: /Ben/ });
  expect(row.textContent).toContain("Sent Breaking Bad S2 E3 · Bit by a Dead Bee");
  expect(within(row).getByLabelText("2 unread")).toBeTruthy();
  expect(row.getAttribute("href")).toBe(`#/community/messages/${BEN}`);
});

it("keeps older chats available when the conversation list refreshes", async () => {
  const first = { friend: ben, unread_count: 0, can_message: true, last_message: message("m1") };
  const older = { ...first, friend: { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", display_name: "Older chat", handle: "older" }, can_message: false };
  let refreshes = 0;
  stubApi(url => {
    if (url.pathname !== "/api/me/conversations") return undefined;
    if (url.searchParams.get("offset") === "1") return json({ items: [older], next_offset: null });
    refreshes += 1;
    return json({ items: [first], next_offset: 1 });
  });
  const onRead = vi.fn();
  const view = render(<Messages token="token" viewerId={ME} onRead={onRead} />);
  const loadMore = await screen.findByRole("button", { name: "Load more chats" });
  loadMore.focus();
  fireEvent.click(loadMore);
  expect(await screen.findByRole("link", { name: /Older chat/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "All chats loaded" }).getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(loadMore);

  view.rerender(<Messages token="refreshed-token" viewerId={ME} onRead={onRead} />);
  await waitFor(() => expect(refreshes).toBe(3));
  expect(screen.getByRole("link", { name: /Older chat/ })).toBeTruthy();
});

it("shows a thread oldest first, marks only received unread messages read, and links attached episodes", async () => {
  const onRead = vi.fn();
  const fetchMock = stubApi((url, init) => {
    if (url.pathname === "/api/me/conversations") return json({ items: [], next_offset: null });
    if (url.pathname === `/api/me/conversations/${BEN}/messages`) return json({ friend: ben, can_message: true, next_cursor: null, items: [
      message("m2", { from_me: false, sender_id: BEN, body: "You have to see this", created_at: "2026-12-10T12:05:00Z",
        title: { media_type: "tv", id: 1396, name: "Breaking Bad", poster_path: null, release_date: null,
          episode: { season_number: 2, episode_number: 3, name: "Bit by a Dead Bee" } } }),
      message("m1", { body: "Any recs?", read_at: "2026-12-10T12:01:00Z" }),
    ] });
    if (url.pathname === `/api/me/conversations/${BEN}/read` && init.method === "POST") return json(null, 204);
    return undefined;
  });
  render(<Messages token="token" viewerId={ME} friendId={BEN} onRead={onRead} />);
  const thread = await screen.findByRole("region", { name: "Chat with Ben" });
  const items = within(thread).getAllByRole("listitem").filter(item => item.classList.contains("message"));
  expect(items.map(item => item.querySelector(".message-body")?.textContent)).toEqual(["Any recs?", "You have to see this"]);
  expect(items[0].textContent).toContain("Read");
  const card = within(thread).getByRole("link", { name: /Breaking Bad/ });
  expect(card.textContent).toContain("S2 E3 · Bit by a Dead Bee");
  expect(card.getAttribute("href")).toBe("#/title/tv/1396/progress");
  await waitFor(() => expect(calls(fetchMock, "POST", /\/read$/)).toHaveLength(1));
  expect(JSON.parse(String(calls(fetchMock, "POST", /\/read$/)[0][1]?.body))).toEqual({ message_ids: ["m2"] });
  await waitFor(() => expect(onRead).toHaveBeenCalled());
});

it("sends trimmed text with Enter and keeps Shift+Enter for new lines", async () => {
  const fetchMock = stubApi((url, init) => {
    if (url.pathname === "/api/me/conversations") return json({ items: [], next_offset: null });
    if (url.pathname === `/api/me/conversations/${BEN}/messages` && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      return json(message("sent", { body: body.body, created_at: "2026-12-10T13:00:00Z" }), 201);
    }
    if (url.pathname === `/api/me/conversations/${BEN}/messages`) return json({ friend: ben, can_message: true, next_cursor: null, items: [] });
    return undefined;
  });
  render(<Messages token="token" viewerId={ME} friendId={BEN} onRead={() => {}} />);
  const box = await screen.findByLabelText("Message Ben");
  fireEvent.change(box, { target: { value: "  Tonight?  " } });
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
  expect(calls(fetchMock, "POST", /\/messages$/)).toHaveLength(0);
  fireEvent.keyDown(box, { key: "Enter" });
  expect(await screen.findByText("Tonight?")).toBeTruthy();
  const [, init] = calls(fetchMock, "POST", /\/messages$/)[0];
  expect(JSON.parse(String(init!.body))).toEqual({ body: "Tonight?" });
  expect((box as HTMLTextAreaElement).value).toBe("");
});

it("attaches a movie from search and an episode from a show", async () => {
  const sent: unknown[] = [];
  stubApi((url, init) => {
    if (url.pathname === "/api/me/conversations") return json({ items: [], next_offset: null });
    if (url.pathname === "/api/catalog/search") return json({ items: [
      { id: 42, media_type: "movie", name: "Arrival", release_date: "2016-11-11", overview: "", poster_path: null },
      { id: 1396, media_type: "tv", name: "Breaking Bad", release_date: "2008-01-20", overview: "", poster_path: null },
    ] });
    if (url.pathname === "/api/catalog/tv/1396") return json({ id: 1396, name: "Breaking Bad", seasons: [
      { season_number: 0, name: "Specials", episode_count: 1 }, { season_number: 1, name: "Season 1", episode_count: 2 }] });
    if (url.pathname === "/api/catalog/tv/1396/seasons/1") return json({ episodes: [
      { episode_number: 1, name: "Pilot" }, { episode_number: 2, name: "Cat's in the Bag..." }] });
    if (url.pathname === `/api/me/conversations/${BEN}/messages` && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      sent.push(body);
      return json(message(`sent-${sent.length}`, { body: body.body ?? null, created_at: `2026-12-10T13:0${sent.length}:00Z` }), 201);
    }
    if (url.pathname === `/api/me/conversations/${BEN}/messages`) return json({ friend: ben, can_message: true, next_cursor: null, items: [] });
    return undefined;
  });
  render(<Messages token="token" viewerId={ME} friendId={BEN} onRead={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Attach title" }));
  fireEvent.change(screen.getByLabelText("Search titles to attach"), { target: { value: "a" } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  fireEvent.click(await screen.findByRole("button", { name: /Arrival/ }));
  expect(screen.getByRole("button", { name: "Remove Arrival" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({ body: null, title: { media_type: "movie", tmdb_id: 42 } });

  fireEvent.click(await screen.findByRole("button", { name: "Attach title" }));
  fireEvent.change(screen.getByLabelText("Search titles to attach"), { target: { value: "b" } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  fireEvent.click(await screen.findByRole("button", { name: /Breaking Bad/ }));
  expect((await screen.findByLabelText("Season") as HTMLSelectElement).value).toBe("1");
  fireEvent.click(await screen.findByRole("button", { name: "S1 E2 · Cat's in the Bag..." }));
  fireEvent.change(screen.getByLabelText("Message Ben"), { target: { value: "This one" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toEqual({ body: "This one", title: { media_type: "tv", tmdb_id: 1396, season_number: 1, episode_number: 2 } });
});

it("keeps history readable but hides the composer when the pair are no longer friends", async () => {
  stubApi(url => {
    if (url.pathname === "/api/me/conversations") return json({ items: [], next_offset: null });
    if (url.pathname === `/api/me/conversations/${BEN}/messages`) return json({ friend: ben, can_message: false, next_cursor: null,
      items: [message("m1", { body: "Old chat" })] });
    return undefined;
  });
  render(<Messages token="token" viewerId={ME} friendId={BEN} onRead={() => {}} />);
  expect(await screen.findByText("Old chat")).toBeTruthy();
  expect(screen.getByText(/only send messages to people who follow you back/)).toBeTruthy();
  expect(screen.queryByLabelText("Message Ben")).toBeNull();
});

it("asks which friend should get a title opened from a title page", async () => {
  stubApi(url => {
    if (url.pathname === "/api/me/conversations") return json({ items: [], next_offset: null });
    if (url.pathname === "/api/me/share-friends") return json({ items: [{ user_id: BEN, display_name: "Ben", handle: "ben" }], next_offset: null });
    if (url.pathname === "/api/catalog/movie/42") return json({ id: 42, name: "Arrival", poster_path: null });
    return undefined;
  });
  render(<Messages token="token" viewerId={ME} attach={{ mediaType: "movie", id: 42 }} onRead={() => {}} />);
  expect((await screen.findByText(/Choose a friend to send/)).textContent).toContain("Arrival");
  fireEvent.click(await screen.findByRole("button", { name: /Ben/ }));
  expect(window.location.hash).toBe(`#/community/messages/${BEN}?attach=movie:42`);
});

it("loads earlier messages with the cursor", async () => {
  const fetchMock = stubApi((url, init) => {
    if (url.pathname === "/api/me/conversations") return json({ items: [], next_offset: null });
    if (url.pathname.endsWith("/read") && init.method === "POST") return json(null, 204);
    if (url.pathname === `/api/me/conversations/${BEN}/messages` && url.searchParams.get("before_id") === "m2") {
      return json({ friend: ben, can_message: true, next_cursor: null, items: [
        message("m1", { body: "First", from_me: false, sender_id: BEN, created_at: "2026-12-09T09:00:00Z" }),
      ] });
    }
    if (url.pathname === `/api/me/conversations/${BEN}/messages`) return json({ friend: ben, can_message: true,
      next_cursor: { before: "2026-12-10T10:00:00Z", before_id: "m2" }, items: [message("m2", { body: "Second", created_at: "2026-12-10T10:00:00Z" })] });
    return undefined;
  });
  render(<Messages token="token" viewerId={ME} friendId={BEN} onRead={() => {}} />);
  await screen.findByText("Second");
  expect(calls(fetchMock, "POST", /\/read$/)).toHaveLength(0);
  await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Load earlier messages" })); });
  expect(await screen.findByText("First")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load earlier messages" })).toBeNull();
  expect(calls(fetchMock, "GET", /\/messages$/).some(([input]) => String(input).includes("before=2026-12-10T10%3A00%3A00Z"))).toBe(true);
  expect(calls(fetchMock, "POST", /\/read$/).map(([, init]) => JSON.parse(String(init?.body))))
    .toEqual([{ message_ids: ["m1"] }]);
});
