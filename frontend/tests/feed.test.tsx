// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAppCaches } from "../src/data/useAppCaches";
import Activity from "../src/components/Activity";
import { clearCatalogCache } from "../src/data/catalogCache";
import { fetchFeed, type Post } from "../src/data/social";

vi.mock("../src/data/social", async (original) => ({ ...await original<typeof import("../src/data/social")>(), fetchFeed: vi.fn() }));
HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
function sendReport() {
  fireEvent.click(screen.getByRole("button", { name: "Send report" }));
}
const fetchMock = vi.mocked(fetchFeed);
afterEach(() => { cleanup(); clearCatalogCache(); vi.resetAllMocks(); vi.unstubAllGlobals(); });
const props = { token: "token", viewerId: "me", scope: "following" as const, onScope: vi.fn(), onOpenProfile: vi.fn(), onOpenTitle: vi.fn(), onEdit: vi.fn(), reloadKey: 0 };
function page(title: string) {
  const post: Post = { id: title, title_name: title, media_type: "movie", tmdb_id: 1, poster_path: null, release_date: null, rating: 4.5, review: "Worth a watch.", created_at: "2026-11-19T12:00:00Z", updated_at: "2026-11-19T12:00:00Z", author: { id: "me", display_name: "Me", handle: "me" } };
  return { items: [post], next_offset: null };
}
function deferred() {
  let resolve!: (data: ReturnType<typeof page>) => void;
  return { promise: new Promise<ReturnType<typeof page>>(done => { resolve = done; }), resolve: (data: ReturnType<typeof page>) => resolve(data) };
}

it("shows profile pictures in Everyone and falls back to initials", async () => {
  const first = { ...page("First review").items[0], poster_path: "/poster.jpg" };
  const author = { id: "other", display_name: "Other Author", handle: "other", has_picture: true };
  const second = { ...first, id: "second", title_name: "Second review", author };
  const third = { ...second, id: "third", title_name: "Third review" };
  fetchMock.mockResolvedValue({ items: [first, second, third], next_offset: null });
  const picture = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ jpeg: "photo" }));
  vi.stubGlobal("fetch", picture);
  render(<Activity {...props} scope="public" />);

  const firstAvatar = (await screen.findByRole("article", { name: "Me on First review" })).querySelector(".avatar");
  expect(firstAvatar?.textContent).toBe("M");
  const picturedCards = screen.getAllByRole("article", { name: /^Other Author on/ });
  const avatars = picturedCards.map(card => card.querySelector(".avatar"));
  await waitFor(() => expect(avatars.map(avatar => avatar?.querySelector("img")?.getAttribute("src")))
    .toEqual(["data:image/jpeg;base64,photo", "data:image/jpeg;base64,photo"]));
  expect(picture).toHaveBeenCalledOnce();
  expect(picture.mock.calls[0][0]).toMatch(/\/api\/profiles\/other\/picture$/);
  expect(new Headers(picture.mock.calls[0][1].headers).get("Authorization")).toBe("Bearer token");
  fireEvent.error(avatars[0]!.querySelector("img")!);
  expect(avatars[0]?.textContent).toBe("OA");
});

it("adds and removes a vote without reordering Everyone", async () => {
  const [first, second] = ["First review", "Second review"].map(title => ({
    ...page(title).items[0], id: title === "First review" ? "first" : "second",
    poster_path: "/poster.jpg", upvote_count: 2, viewer_upvoted: false,
  }));
  fetchMock.mockResolvedValue({ items: [first, second], next_offset: null });
  const vote = vi.fn(async (_path: string, options: RequestInit) =>
    Response.json(options.method === "PUT"
      ? { upvote_count: 3, viewer_upvoted: true }
      : { upvote_count: 2, viewer_upvoted: false }));
  vi.stubGlobal("fetch", vote);
  render(<Activity {...props} scope="public" />);

  const review = within(await screen.findByRole("article", { name: "Me on Second review" }));
  expect(review.getByText("2 upvotes")).toBeTruthy();
  const button = review.getByRole("button", { name: "Upvote" });
  act(() => { button.click(); button.click(); });
  await review.findByText("3 upvotes");
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(vote).toHaveBeenCalledOnce();
  expect(vote.mock.calls[0][0]).toMatch(/\/api\/posts\/second\/upvote$/);
  expect(vote.mock.calls[0][1].method).toBe("PUT");
  act(() => { button.click(); button.click(); });
  await review.findByText("2 upvotes");
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(vote).toHaveBeenCalledTimes(2);
  expect(vote.mock.calls[1][1].method).toBe("DELETE");
  expect(screen.getAllByRole("article").map(card => card.getAttribute("aria-label"))).toEqual([
    "Me on First review", "Me on Second review",
  ]);
});

it("keeps loaded posts on a page failure and retries the same offset without duplicates", async () => {
  const first = page("First review").items[0];
  const older = page("Older review").items[0];
  fetchMock.mockResolvedValueOnce({ items: [first], next_offset: 30 })
    .mockRejectedValueOnce(new Error("Could not load older posts."))
    .mockResolvedValueOnce({ items: [first, older], next_offset: null });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ poster_path: null })));
  render(<Activity {...props} />);
  const button = await screen.findByRole("button", { name: "Load more reviews" });
  button.focus();
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("older posts");
  expect(screen.getByRole("article", { name: "Me on First review" })).toBeTruthy();
  expect(screen.queryByText("The feed is unavailable.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading reviews" }));
  await screen.findByRole("article", { name: "Me on Older review" });
  expect(screen.getAllByRole("article", { name: "Me on First review" })).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fetchMock.mock.calls.slice(1)).toEqual([["token", "following", 30], ["token", "following", 30]]);
  const finished = screen.getByRole("button", { name: "All reviews loaded" });
  expect(document.activeElement).toBe(finished);
  expect(finished.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(finished);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("ignores a pending older page when the feed scope changes", async () => {
  const pending = deferred();
  fetchMock.mockResolvedValueOnce({ ...page("First following"), next_offset: 30 })
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(page("Public review"));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ poster_path: null })));
  const view = render(<Activity {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more reviews" }));
  view.rerender(<Activity {...props} scope="public" />);
  await screen.findByRole("article", { name: "Me on Public review" });
  await act(async () => pending.resolve(page("Obsolete review")));
  expect(screen.queryByRole("article", { name: "Me on Obsolete review" })).toBeNull();
  expect(screen.queryByRole("button", { name: "All reviews loaded" })).toBeNull();
});

it("reports another viewer's post and confirms the submission", async () => {
  const own = { ...page("My review").items[0], poster_path: "/mine.jpg" };
  const other = { ...own, id: "report-target", title_name: "Their review", author: { id: "other", display_name: "Other", handle: "other" } };
  fetchMock.mockResolvedValue({ items: [own, other], next_offset: null });
  const report = vi.fn(async (_path: string, _options: RequestInit) => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", report);
  render(<Activity {...props} />);
  const foreignPost = within(await screen.findByRole("article", { name: "Other on Their review" }));
  const reportButton = foreignPost.getByRole("button", { name: "Report review" });
  reportButton.focus();
  fireEvent.click(reportButton);
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(document.activeElement).toBe(cancel);
  fireEvent.click(cancel);
  expect(report).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(reportButton);
  fireEvent.click(reportButton);
  sendReport();
  await foreignPost.findByRole("button", { name: "Report sent" });
  expect(foreignPost.getByRole("status").textContent).toBe("Report sent");
  expect(document.activeElement).toBe(reportButton);
  expect(reportButton.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(reportButton);
  expect(report).toHaveBeenCalledOnce();
  expect(within(screen.getByRole("article", { name: "Me on My review" })).queryByRole("button", { name: "Report review" })).toBeNull();
  expect(report.mock.calls[0][0]).toMatch(/\/api\/posts\/report-target\/report$/);
  expect(report.mock.calls[0][1].method).toBe("PUT");
});

it("can retry a failed report from the same focused button", async () => {
  const post = { ...page("Their review").items[0], poster_path: "/poster.jpg",
    author: { id: "other", display_name: "Other", handle: "other" } };
  fetchMock.mockResolvedValue({ items: [post], next_offset: null });
  const report = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", report);
  render(<Activity {...props} />);
  const button = await screen.findByRole("button", { name: "Report review" });
  button.focus();
  fireEvent.click(button);
  sendReport();
  const retry = await screen.findByRole("button", { name: "Retry report" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  sendReport();
  await screen.findByRole("button", { name: "Report sent" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(report).toHaveBeenCalledTimes(2);
});

it("submits only one report while synchronous clicks are pending", async () => {
  const post = { ...page("Their review").items[0], poster_path: "/poster.jpg",
    author: { id: "other", display_name: "Other", handle: "other" } };
  fetchMock.mockResolvedValue({ items: [post], next_offset: null });
  let finish!: (response: Response) => void;
  const report = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", report);
  render(<Activity {...props} />);
  const button = await screen.findByRole("button", { name: "Report review" });
  button.focus();
  fireEvent.click(button);
  const confirm = screen.getByRole("button", { name: "Send report" });
  act(() => { confirm.click(); confirm.click(); });
  expect(report).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Sending report…" })).toBe(button);
  expect(document.activeElement).toBe(button);
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(screen.getByRole("button", { name: "Report sent" })).toBe(button);
});

it("fills in missing posters from the catalog without duplicate title requests", async () => {
  const first = page("First review").items[0];
  const second = { ...first, id: "second", author: { id: "other", display_name: "Other", handle: "other" } };
  fetchMock.mockResolvedValueOnce({ items: [first, second], next_offset: null });
  const catalog = vi.fn().mockResolvedValue(new Response(JSON.stringify({ poster_path: "/poster.jpg" })));
  vi.stubGlobal("fetch", catalog);
  render(<Activity {...props} />);
  const posters = await screen.findAllByRole("link", { name: "Open First review details" });
  await waitFor(() => {
    expect(posters.map(button => button.querySelector("img")?.getAttribute("src"))).toEqual([
      "https://image.tmdb.org/t/p/w185/poster.jpg",
      "https://image.tmdb.org/t/p/w185/poster.jpg",
    ]);
  });
  expect(catalog).toHaveBeenCalledTimes(1);
  expect(catalog.mock.calls[0][0]).toMatch(/\/api\/catalog\/movie\/1$/);
});

it("keeps the current feed visible until the next tab is ready", async () => {
  const pending = deferred();
  fetchMock.mockResolvedValueOnce(page("Following title")).mockReturnValueOnce(pending.promise);
  const view = render(<Activity {...props} />);
  await screen.findByRole("link", { name: /^Following title/ });
  view.rerender(<Activity {...props} scope="public" />);
  expect(screen.queryByText("Loading activity…")).toBeNull();
  expect(screen.getByRole("button", { name: /^Following$/, pressed: true })).toBeTruthy();
  expect(screen.getByRole("link", { name: /^Following title/ })).toBeTruthy();
  await act(async () => pending.resolve(page("Public title")));
  expect(screen.getByRole("button", { name: "Everyone", pressed: true })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /^Following title/ })).toBeNull();
  expect(screen.getByRole("link", { name: /^Public title/ })).toBeTruthy();
});

it("ignores late responses when switching tabs quickly", async () => {
  const publicRequest = deferred();
  fetchMock.mockResolvedValueOnce(page("First following"))
    .mockReturnValueOnce(publicRequest.promise).mockResolvedValueOnce(page("Fresh following"));
  const view = render(<Activity {...props} />);
  await screen.findByRole("link", { name: /^First following/ });
  view.rerender(<Activity {...props} scope="public" />);
  view.rerender(<Activity {...props} scope="following" />);
  await screen.findByRole("link", { name: /^Fresh following/ });
  await act(async () => publicRequest.resolve(page("Stale public")));
  expect(screen.queryByRole("link", { name: /^Stale public/ })).toBeNull();
  expect(screen.getByRole("link", { name: /^Fresh following/ })).toBeTruthy();
});

it("does not retain another account's feed when the session changes", async () => {
  const pending = deferred();
  fetchMock.mockResolvedValueOnce(page("Private title")).mockReturnValueOnce(pending.promise);
  const view = render(<Activity {...props} />);
  await screen.findByRole("link", { name: /^Private title/ });
  view.rerender(<Activity {...props} token="another-token" viewerId="another-user" />);
  expect(screen.queryByRole("link", { name: /^Private title/ })).toBeNull();
  expect(screen.getByText("Loading activity…")).toBeTruthy();
  await act(async () => pending.resolve(page("New account title")));
});

it("reflects a completed upvote after token renewal", async () => {
  const post = { ...page("Renewal review").items[0], poster_path: "/poster.jpg", upvote_count: 2, viewer_upvoted: false };
  fetchMock.mockResolvedValue({ items: [post], next_offset: null });
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const view = render(<Activity {...props} scope="public" />);
  fireEvent.click(await screen.findByRole("button", { name: "Upvote" }));
  view.rerender(<Activity {...props} token="renewed-token" scope="public" />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("renewed-token", "public"));
  await screen.findByRole("button", { name: "Upvote" });
  await act(async () => finish(Response.json({ upvote_count: 3, viewer_upvoted: true })));
  await waitFor(() => expect(screen.getByRole("button", { name: "Upvote" }).getAttribute("aria-pressed")).toBe("true"));
});


it.each([false, true])("keeps a saved vote when a renewed feed read finishes later (%s)", async switchAccount => {
  const post = { ...page("Late feed").items[0], poster_path: "/poster.jpg", upvote_count: 2, viewer_upvoted: false };
  const refreshed = deferred();
  fetchMock.mockResolvedValueOnce({ items: [post], next_offset: null }).mockReturnValueOnce(refreshed.promise);
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const view = render(<Activity {...props} scope="public" />);
  fireEvent.click(await screen.findByRole("button", { name: "Upvote" }));
  view.rerender(<Activity {...props} viewerId={switchAccount ? "other" : "me"} token="renewed" scope="public" />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await act(async () => finish(Response.json({ upvote_count: 3, viewer_upvoted: true })));
  await act(async () => refreshed.resolve({ items: [post], next_offset: null }));
  const button = await screen.findByRole("button", { name: "Upvote" });
  expect(button.getAttribute("aria-pressed")).toBe(switchAccount ? "false" : "true");
});


it("refreshes a renewed feed when a vote finishes after leaving Activity", async () => {
  let saved = false;
  const post = { ...page("Routed vote").items[0], poster_path: "/poster.jpg" };
  fetchMock.mockImplementation(async () => ({ items: [{ ...post, upvote_count: saved ? 1 : 0, viewer_upvoted: saved }], next_offset: null }));
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  function Routed({ active, token }: { active: boolean; token: string }) {
    const caches = useAppCaches(token, "me", "public");
    return active ? <Activity {...props} token={token} scope="public" cache={caches.activity}
      reloadKey={caches.socialVersion} onUpvotePersisted={caches.refreshSocial} /> : <p>Another route</p>;
  }
  const view = render(<Routed active token="first" />);
  fireEvent.click(await screen.findByRole("button", { name: "Upvote" }));
  view.rerender(<Routed active={false} token="renewed" />);
  view.rerender(<Routed active token="renewed" />);
  await screen.findByRole("button", { name: "Upvote" });
  saved = true;
  await act(async () => finish(Response.json({ upvote_count: 1, viewer_upvoted: true })));
  await waitFor(() => expect(screen.getByRole("button", { name: "Upvote" }).getAttribute("aria-pressed")).toBe("true"));
});
