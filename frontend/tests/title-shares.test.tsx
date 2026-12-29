// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import ShareTitle from "../src/components/ShareTitle";
import App from "../src/App";
import TitleDetails from "../src/pages/TitlePage";
import ShareInbox from "../src/components/ShareInbox";
import { clearCatalogCache } from "../src/data/catalogCache";
import type { TitleShare } from "../src/data/titleShares";

const auth = vi.hoisted(() => ({ changed: null as ((event: string, session: Session | null) => void) | null }));
vi.mock("../src/data/auth", () => ({ authCallbackError: null, supabase: { auth: {
  onAuthStateChange(callback: typeof auth.changed) { auth.changed = callback; return { data: { subscription: { unsubscribe() {} } } }; },
} } }));

const viewer = "11111111-1111-4111-8111-111111111111";
const title = { id: 42, media_type: "tv", name: "Severance", poster_path: null, overview: "A show.",
  release_date: "2022-01-01", genres: [], seasons: [], runtime: null, availability: { flatrate: [], rent: [], buy: [], link: null } };
const friends = [{ user_id: "22222222-2222-4222-8222-222222222222", display_name: "Maya", handle: "maya" },
  { user_id: "33333333-3333-4333-8333-333333333333", display_name: "Jules", handle: "jules" }];
const incoming: TitleShare = { id: "44444444-4444-4444-8444-444444444444", media_type: "tv", tmdb_id: 42, title_name: "Severance",
  poster_path: null, release_date: "2022-01-01", note: "Try this on Friday.", sender_name: "Maya",
  created_at: "2026-12-01T12:00:00Z", seen_at: null };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

afterEach(() => {
  cleanup();
  clearCatalogCache();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
  auth.changed = null;
  window.history.replaceState(null, "", "/");
});

it("opens a public title hash for a guest, shares the preview URL, and copies the direct title URL", async () => {
  const share = vi.fn(async (_data: ShareData) => {});
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "share", { value: share, configurable: true });
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => Response.json(
    String(input).endsWith("/api/catalog/tv/42") ? title : { items: [] },
  )));
  window.history.replaceState(null, "", "/#/title/tv/42");
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", null));
  const dialog = within(await screen.findByRole("region", { name: "Severance details" }));
  expect(dialog.queryByRole("button", { name: "Send in Messages" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Share", exact: true }));
  expect(share).toHaveBeenCalledWith({ title: "Severance", text: "Check out Severance on OdinStream.", url: expect.stringMatching(/\/s\/tv\/42$/) });
  fireEvent.click(dialog.getByRole("button", { name: "Copy link" }));
  await dialog.findByText("Link copied.");
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/#/title/tv/42`);
  fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  expect(window.location.hash).toBe("#/home");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("includes the optional sender profile in both the text and the copied link", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  render(<ShareTitle title={{ ...title, media_type: "tv" }} token="token" viewerId={viewer} />);

  const text = screen.getByRole("link", { name: "Text a friend" });
  const body = () => decodeURIComponent(text.getAttribute("href")!.split("body=")[1]);
  expect(body()).toMatch(new RegExp(`Check out Severance on OdinStream\\. .*/s/tv/42\\?profile=${viewer}$`));
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("Link copied.");
  expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/#/title/tv/42?profile=${viewer}`);

  fireEvent.click(screen.getByRole("checkbox", { name: "Include my profile in the link" }));
  expect(body()).toMatch(/\/s\/tv\/42$/);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("Link copied.");
  expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/#/title/tv/42`);
});

it.each([
  ["iPhone", "sms:&body="],
  ["Android", "sms:?body="],
])("uses the %s Messages URL format", (userAgent, prefix) => {
  const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  try {
    render(<ShareTitle title={{ ...title, media_type: "tv" }} token={null} />);
    const href = screen.getByRole("link", { name: "Text a friend" }).getAttribute("href")!;
    expect(href.startsWith(prefix)).toBe(true);
    expect(decodeURIComponent(href.slice(prefix.length))).toMatch(/\/s\/tv\/42$/);
  } finally {
    agent.mockRestore();
  }
});

it("opens a shared title for a guest and resumes the requested profile after sign-in", async () => {
  const sender = friends[0].user_id;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/catalog/tv/42") return Response.json(title);
    if (path === "/api/me/setup") return Response.json({ setup_complete: true });
    if (path === "/api/me/profile") return Response.json({ id: viewer, display_name: "Viewer" });
    if (path === `/api/profiles/${sender}`) return Response.json({
      id: sender, display_name: "Maya", handle: "maya", visibility: "private",
    });
    return Response.json({ items: [], next_offset: null });
  });
  vi.stubGlobal("fetch", fetchMock);
  window.history.replaceState(null, "", `/#/title/tv/42?profile=${sender}`);
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", null));
  await screen.findByRole("heading", { name: "Severance" });
  fireEvent.click(screen.getByRole("link", { name: "View shared profile" }));
  expect(window.location.hash).toBe(`#/account?profile=${sender}`);
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith(`/api/profiles/${sender}`))).toBe(false);

  await act(async () => auth.changed!("SIGNED_IN", { access_token: "token", user: { id: viewer } } as Session));
  await screen.findByRole("heading", { name: "Maya" });
  expect(window.location.hash).toBe(`#/profile/${sender}`);
  expect(screen.getByRole("button", { name: "Request to follow" })).toBeTruthy();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes(`/api/profiles/${sender}/posts`))).toBe(false);
});

it("moves focus to the manual copy field when the clipboard is unavailable", async () => {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockRejectedValue(new Error("Clipboard unavailable")) }, configurable: true,
  });
  render(<ShareTitle title={{ ...title, media_type: "tv" }} token={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Public title link" });
  expect(field.value).toBe(`${window.location.origin}/#/title/tv/42`);
  expect(document.activeElement).toBe(field);
  expect(field.selectionStart).toBe(0);
  expect(field.selectionEnd).toBe(field.value.length);
});

it("moves focus into the friend picker and returns it on Escape", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: friends, next_offset: null })));
  render(<ShareTitle title={{ ...title, media_type: "tv" }} token="token" />);
  const opener = screen.getByRole("button", { name: "Send in Messages" });
  fireEvent.click(opener);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Send in Messages" }));
  const friend = await screen.findByRole("checkbox", { name: /Maya/ });
  friend.focus();
  fireEvent.keyDown(friend, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Send in Messages" })).toBeNull();
  expect(opener.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(opener);
});

it("sends a verified title with a note to multiple selected friends", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/me/share-friends") return Response.json({ items: friends, next_offset: null });
    if (path.endsWith("/messages")) return Response.json({}, { status: 201 });
    if (path === "/api/catalog/tv/42") return Response.json(title);
    return Response.json({ items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<TitleDetails selection={{ media_type: "tv", id: 42 }} token="token" onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Send in Messages" }));
  const picker = within(await screen.findByRole("region", { name: "Send in Messages" }));
  fireEvent.click(await picker.findByRole("checkbox", { name: /Maya/ }));
  fireEvent.click(picker.getByRole("checkbox", { name: /Jules/ }));
  fireEvent.change(picker.getByRole("textbox", { name: "Note (optional)" }), { target: { value: "Try this!" } });
  fireEvent.click(picker.getByRole("button", { name: "Send", exact: true }));
  await screen.findByText("Sent to 2 friends in Messages.");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Send in Messages" }));
  const submissions = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(submissions.map(([url]) => new URL(String(url)).pathname))
    .toEqual(friends.map(friend => `/api/me/conversations/${friend.user_id}/messages`));
  for (const [, request] of submissions) {
    expect(JSON.parse(String(request?.body))).toEqual({ body: "Try this!", title: { media_type: "tv", tmdb_id: 42 } });
  }
  expect(screen.queryByRole("link", { name: "Message a friend" })).toBeNull();
});

it.each([503, 200])("preserves the inbox and retries after an unusable older page (HTTP %i)", async status => {
  const older = { ...incoming, id: "55555555-5555-4555-8555-555555555555", title_name: "Older title" };
  const cursor = { before: incoming.created_at, before_id: incoming.id };
  const failure = status === 503
    ? Response.json({ message: "Inbox temporarily unavailable." }, { status })
    : Response.json({ items: [older], next_cursor: cursor, unseen_count: 2 });
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ items: [incoming], next_cursor: cursor, unseen_count: 2 }))
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(Response.json({
      items: [{ ...incoming, title_name: "Stale title" }, older, older], next_cursor: null, unseen_count: 2,
    }));
  vi.stubGlobal("fetch", request);
  render(<ShareInbox token="token" onOpenTitle={vi.fn()} onSharesChanged={vi.fn()} onSaved={vi.fn()} />);

  fireEvent.click(await screen.findByRole("button", { name: "Load more shares" }));
  expect((await screen.findByRole("alert")).textContent).toBe(status === 503
    ? "Inbox temporarily unavailable." : "Couldn’t load older shares.");
  expect(screen.getByRole("link", { name: "Open Severance" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Open Older title" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));

  await screen.findByRole("link", { name: "Open Older title" });
  expect(screen.getAllByRole("link", { name: "Open Severance" })).toHaveLength(1);
  expect(screen.queryByRole("link", { name: "Open Stale title" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
  for (const [url] of request.mock.calls.slice(1)) {
    const params = new URL(String(url), window.location.origin).searchParams;
    expect(params.get("before")).toBe(cursor.before);
    expect(params.get("before_id")).toBe(cursor.before_id);
  }
});

it("uses the share ID to advance the inbox cursor when timestamps tie", async () => {
  const tied = { ...incoming, id: "33333333-3333-4333-8333-333333333333", title_name: "Same time" };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({
      items: [incoming], next_cursor: { before: incoming.created_at, before_id: incoming.id }, unseen_count: 2,
    }))
    .mockResolvedValueOnce(Response.json({
      items: [tied], next_cursor: { before: tied.created_at, before_id: tied.id }, unseen_count: 2,
    }))
    .mockResolvedValueOnce(Response.json({ items: [], next_cursor: null, unseen_count: 2 }));
  vi.stubGlobal("fetch", request);
  render(<ShareInbox token="token" onOpenTitle={vi.fn()} onSharesChanged={vi.fn()} onSaved={vi.fn()} />);

  fireEvent.click(await screen.findByRole("button", { name: "Load more shares" }));
  await screen.findByRole("link", { name: "Open Same time" });
  fireEvent.click(screen.getByRole("button", { name: "Load more shares" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Load more shares" })).toBeNull());

  const last = new URL(String(request.mock.calls[2][0]), window.location.origin).searchParams;
  expect(last.get("before")).toBe(incoming.created_at);
  expect(last.get("before_id")).toBe(tied.id);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("ignores an older inbox page that finishes after the viewer's session changes", async () => {
  const older = { ...incoming, id: "55555555-5555-4555-8555-555555555555", title_name: "Obsolete page" };
  const updated = { ...incoming, title_name: "Updated inbox" };
  const pending = Promise.withResolvers<Response>();
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({
      items: [incoming], next_cursor: { before: incoming.created_at, before_id: incoming.id }, unseen_count: 2,
    }))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ items: [updated], next_cursor: null, unseen_count: 1 }));
  vi.stubGlobal("fetch", request);
  const actions = { onOpenTitle: vi.fn(), onSharesChanged: vi.fn(), onSaved: vi.fn() };
  const view = render(<ShareInbox token="initial-token" {...actions} />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more shares" }));

  view.rerender(<ShareInbox token="renewed-token" {...actions} />);
  await screen.findByRole("link", { name: "Open Updated inbox" });
  expect(request.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => pending.resolve(Response.json({ items: [older], next_cursor: null, unseen_count: 0 })));

  expect(screen.getByRole("link", { name: "Open Updated inbox" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Open Obsolete page" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["Open", "Add to watchlist", "Dismiss"])("ignores obsolete %s share completions and duplicate clicks", async action => {
  let finish!: (response: Response) => void;
  const request = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(Response.json({ items: [incoming], next_cursor: null, unseen_count: 1 })));
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  const saved = vi.fn();
  const open = vi.fn();
  const view = render(<ShareInbox token="token"
    onOpenTitle={open} onSharesChanged={changed} onSaved={saved} />);
  const button = await screen.findByRole(action === "Open" ? "link" : "button", { name: action === "Add to watchlist" ? "Add Severance to watchlist" : `${action} Severance` });
  act(() => { button.click(); button.click(); });
  expect(request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(1);

  view.unmount();
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(changed).toHaveBeenCalledTimes(action === "Add to watchlist" ? 0 : 1);
  expect(saved).toHaveBeenCalledTimes(action === "Add to watchlist" ? 1 : 0);
});

it.each([false, true])("keeps a dismissal pending and restores inbox focus unless the viewer moved away (%s)", async moveAway => {
  let finish!: (response: Response) => void;
  const request = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method === "DELETE"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(Response.json({ items: [incoming], next_cursor: null, unseen_count: 1 })));
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  render(<><ShareInbox token="token" onOpenTitle={vi.fn()} onSharesChanged={changed} onSaved={vi.fn()} /><button>Other action</button></>);
  const dismiss = await screen.findByRole("button", { name: "Dismiss Severance" });
  dismiss.focus();
  act(() => { dismiss.click(); dismiss.click(); });
  expect(document.activeElement).toBe(dismiss);
  expect(dismiss.getAttribute("aria-disabled")).toBe("true");
  expect(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
  const other = screen.getByRole("button", { name: "Other action" });
  if (moveAway) other.focus();
  await act(async () => finish(new Response(null, { status: 204 })));
  await screen.findByText("No titles have been shared with you yet.");
  expect(document.activeElement).toBe(moveAway ? other : screen.getByRole("region", { name: "Shared titles" }));
  expect(screen.getByRole("status").textContent).toBe("No titles have been shared with you yet.");
  expect(changed).toHaveBeenCalledOnce();
});

it("keeps focus and the friend dialog open while one send is pending", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(Response.json({ items: friends, next_offset: null })));
  vi.stubGlobal("fetch", request);
  render(<ShareTitle title={{ ...title, media_type: "tv" }} token="token" />);
  fireEvent.click(screen.getByRole("button", { name: "Send in Messages" }));
  const dialog = await screen.findByRole("region", { name: "Send in Messages" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Maya/ }));
  const button = within(dialog).getByRole("button", { name: "Send", exact: true });
  button.focus();
  act(() => { button.click(); button.click(); });
  expect(request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("region", { name: "Send in Messages" })).toBe(dialog);
  await act(async () => finish(Response.json({}, { status: 201 })));
  await screen.findByText("Sent to 1 friend in Messages.");
  expect(screen.queryByRole("region", { name: "Send in Messages" })).toBeNull();
});

it("keeps a pending send open and retries only the friend whose message failed", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const submit = vi.fn()
    .mockReturnValueOnce(pending)
    .mockImplementation(async () => Response.json({}, { status: 201 }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) =>
    options?.method === "POST" ? submit(input, options) : Response.json({ items: friends, next_offset: null })));
  render(<ShareTitle title={{ ...title, media_type: "tv" }} token="token" />);
  const opener = screen.getByRole("button", { name: "Send in Messages" });
  fireEvent.click(opener);
  const picker = within(screen.getByRole("region", { name: "Send in Messages" }));
  const friend = await picker.findByRole<HTMLInputElement>("checkbox", { name: /Maya/ });
  const otherFriend = picker.getByRole<HTMLInputElement>("checkbox", { name: /Jules/ });
  fireEvent.click(friend);
  fireEvent.click(otherFriend);
  fireEvent.change(picker.getByRole("textbox", { name: "Note (optional)" }), { target: { value: "Try this!" } });
  const send = picker.getByRole("button", { name: "Send", exact: true });
  send.focus();
  fireEvent.click(send);
  expect(document.activeElement).toBe(send);
  expect(send.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(send);
  expect(opener.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(opener);
  fireEvent.keyDown(picker.getByRole("heading"), { key: "Escape" });
  expect(opener.getAttribute("aria-expanded")).toBe("true");
  expect(submit).toHaveBeenCalledTimes(2);

  await act(async () => finish(Response.json({ message: "Sharing is busy. Try again." }, { status: 429 })));
  expect(picker.getByRole("alert").textContent).toContain("Sharing is busy.");
  expect(friend.checked).toBe(true);
  expect(otherFriend.disabled).toBe(true);
  fireEvent.click(picker.getByRole("button", { name: "Send", exact: true }));
  await screen.findByText("Sent to 2 friends in Messages.");
  expect(submit).toHaveBeenCalledTimes(3);
  expect(submit.mock.calls[2][0]).toBe(submit.mock.calls[0][0]);
  expect(submit.mock.calls[2][1].body).toBe(submit.mock.calls[0][1].body);
});

it("keeps earlier recommendations accessible in Messages and preserves their actions", async () => {
  let item: TitleShare | null = incoming;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname;
    if (path === "/api/me/setup") return Response.json({ setup_complete: true });
    if (path === "/api/me/profile") return Response.json({ id: viewer, display_name: "Viewer" });
    if (path === "/api/me/messages/unread") return Response.json({ count: 2 });
    if (path === `/api/me/shares/${incoming.id}/seen`) {
      item = { ...incoming, seen_at: "2026-12-01T16:00:00Z" };
      return new Response(null, { status: 204 });
    }
    if (path === `/api/me/shares/${incoming.id}` && init?.method === "DELETE") {
      item = null;
      return new Response(null, { status: 204 });
    }
    if (path === "/api/me/shares") {
      const unseen = item && !item.seen_at ? 1 : 0;
      const items = item && (!url.searchParams.has("unseen_only") || unseen) ? [item] : [];
      return Response.json({ items, unseen_count: unseen, next_cursor: null });
    }
    if (path === "/api/me/saved-titles" && init?.method === "POST") return Response.json({}, { status: 201 });
    if (path === "/api/catalog/tv/42") return Response.json(title);
    return Response.json({ items: [], next_offset: null });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<App />);
  await act(async () => auth.changed!("INITIAL_SESSION", { access_token: "token", user: { id: viewer } } as Session));
  await screen.findByRole("heading", { name: "From friends" });
  const mainNav = within(screen.getByRole("navigation", { name: "Main navigation" }));
  const community = await mainNav.findByRole("link", { name: /Community.*2 unread messages.*1 unseen recommendation/ });
  expect(within(community).getByRole("img").textContent?.trim()).toBe("3");
  expect(mainNav.queryByRole("link", { name: "Messages" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Open Messages" }));
  expect(community.getAttribute("aria-current")).toBe("page");
  const views = within(await screen.findByRole("group", { name: "Community views" }));
  expect(views.getByRole("button", { name: "Feed" })).toBeTruthy();
  expect(views.getByRole("button", { name: /Messages.*2 unread messages.*1 unseen recommendation/, pressed: true })).toBeTruthy();
  expect(views.queryByRole("button", { name: /^Shared titles/ })).toBeNull();
  await screen.findByRole("region", { name: "Earlier recommendations" });
  expect(window.location.hash).toBe("#/community/messages");
  await screen.findByText("Try this on Friday.");

  fireEvent.click(screen.getByRole("button", { name: "Add Severance to watchlist" }));
  await screen.findByText("Added to your watchlist.");
  fireEvent.click(screen.getByRole("link", { name: "Open Severance" }));
  const dialog = within(await screen.findByRole("region", { name: "Severance details" }));
  await waitFor(() => expect(mainNav.getByRole("link", { name: /Community.*0 unseen recommendations/ })).toBeTruthy());
  fireEvent.click(dialog.getByRole("button", { name: "Back to Community" }));
  const earlier = within(await screen.findByRole("region", { name: "Earlier recommendations" }));
  fireEvent.click(earlier.getByRole("button", { name: "Dismiss Severance" }));
  await screen.findByText("No titles have been shared with you yet.");
  expect(window.location.hash).toBe("#/community/messages");
});
