// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Profile from "../src/components/Profile";
import { ProfileEditor } from "../src/components/ProfileSettings";
import ProfileSafetySettings, { ProfileSafetyActions } from "../src/components/ProfileSafety";
import { createPageCache } from "../src/data/pageCache";
import { fetchProfilePosts, type Post, type Profile as ProfileData } from "../src/data/social";
import { useState } from "react";
import type { ProfileSection, ProfileSettingsSection } from "../src/data/navigation";

const profile = { id: "me", display_name: "Raif", handle: "RaifR", bio: "", post_count: 0, follower_count: 0, following_count: 0, viewer_follows: false, visibility: "private" };
const changed = vi.fn();
const props = { token: "token", viewerId: "me", profileId: "me", reloadKey: 0, onOpenProfile: vi.fn(), onOpenTitle: vi.fn(), onEdit: vi.fn(), onChanged: changed };
beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function review(id: string): Post {
  return { id, media_type: "movie", tmdb_id: 1, title_name: `Movie ${id}`, poster_path: "/poster.jpg",
    release_date: "2026-01-01", rating: 4, review: `Review ${id}`, created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z", author: profile };
}

it("loads older profile reviews, removes overlapping entries, and stops at the last page", async () => {
  const request = vi.fn(async (url: string) => Response.json(url.includes("/posts?offset=30")
    ? { items: [review("first"), review("older")], next_offset: null }
    : url.endsWith("/posts") ? { items: [review("first")], next_offset: 30 } : profile));
  vi.stubGlobal("fetch", request);
  render(<Profile {...props} />);
  const loadMore = await screen.findByRole("button", { name: "Load more reviews" });
  loadMore.focus();
  fireEvent.click(loadMore);
  await screen.findByText("Review older");
  expect(screen.getAllByText("Review first")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Load more reviews" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "All reviews loaded" }));
  expect(screen.getByRole("status").textContent).toBe("All reviews loaded.");
  fireEvent.click(screen.getByRole("button", { name: "All reviews loaded" }));
  expect(request.mock.calls.filter(([url]) => url.includes("?offset=30"))).toHaveLength(1);
  expect(request.mock.calls.some(([url]) => url.endsWith("/posts?offset=30"))).toBe(true);
});

it("keeps the first reviews visible after a page failure and retries the same offset", async () => {
  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/posts?offset=30")) {
      attempts += 1;
      return attempts === 1 ? Response.json({ message: "Please retry." }, { status: 503 })
        : Response.json({ items: [review("older")], next_offset: null });
    }
    return Response.json(url.endsWith("/posts") ? { items: [review("first")], next_offset: 30 } : profile);
  }));
  render(<Profile {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more reviews" }));
  await screen.findByRole("alert");
  expect(screen.getByText("Review first")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading reviews" }));
  await screen.findByText("Review older");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(attempts).toBe(2);
});

it("ignores an older page after navigating to another profile", async () => {
  let finish!: (value: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("?offset=30")) return new Promise<Response>(resolve => { finish = resolve; });
    if (url.includes("/other/posts")) return Response.json({ items: [review("other")], next_offset: null });
    return Response.json(url.endsWith("/posts") ? { items: [review("first")], next_offset: 30 }
      : { ...profile, visibility: "public", can_view_posts: true });
  }));
  const view = render(<Profile {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more reviews" }));
  view.rerender(<Profile {...props} profileId="other" />);
  await screen.findByText("Review other");
  await act(async () => finish(Response.json({ items: [review("obsolete")], next_offset: null })));
  expect(screen.queryByText("Review obsolete")).toBeNull();
  expect(screen.queryByText("Review first")).toBeNull();
});

it("retains pagination metadata in the owner's first-page cache", async () => {
  const summary = createPageCache<ProfileData>(async () => ({ ...profile, visibility: "private" }));
  const posts = createPageCache(() => fetchProfilePosts("token", "me"));
  summary.store({ ...profile, visibility: "private" });
  posts.store({ items: [review("cached")], next_offset: 30 });
  const request = vi.fn(async () => Response.json({ items: [review("older")], next_offset: null }));
  vi.stubGlobal("fetch", request);
  render(<Profile {...props} ownProfile={{ summary, posts }} />);
  const loadMore = await screen.findByRole("button", { name: "Load more reviews" });
  await waitFor(() => expect(loadMore.getAttribute("aria-disabled")).toBe("false"));
  fireEvent.click(loadMore);
  await screen.findByText("Review older");
  expect(request).toHaveBeenCalledTimes(1);
  expect(posts.peek()?.next_offset).toBe(30);
});

it("discards a pending page when the session changes", async () => {
  let finish!: (value: Response) => void;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (new Headers(options?.headers).get("Authorization") === "Bearer replacement") {
      return Response.json(url.endsWith("/posts") ? { items: [review("replacement")], next_offset: null }
        : { ...profile, id: "another-viewer" });
    }
    if (url.includes("?offset=30")) return new Promise<Response>(resolve => { finish = resolve; });
    return Response.json(url.endsWith("/posts") ? { items: [review("first")], next_offset: 30 } : profile);
  });
  vi.stubGlobal("fetch", request);
  const view = render(<Profile {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more reviews" }));
  view.rerender(<Profile {...props} token="replacement" viewerId="another-viewer" />);
  expect(screen.queryByText("Review first")).toBeNull();
  await screen.findByText("Review replacement");
  await act(async () => finish(Response.json({ items: [review("obsolete")], next_offset: null })));
  expect(screen.queryByText("Review obsolete")).toBeNull();
});

it("waits for a refreshed first page before allowing another page request", async () => {
  let finish!: (value: Response) => void;
  let calls = 0;
  const request = vi.fn(async (url: string) => {
    if (url.endsWith("/posts")) {
      calls += 1;
      if (calls === 2) return new Promise<Response>(resolve => { finish = resolve; });
      return Response.json({ items: [review("first")], next_offset: 30 });
    }
    return Response.json(profile);
  });
  vi.stubGlobal("fetch", request);
  const view = render(<Profile {...props} />);
  await screen.findByRole("button", { name: "Load more reviews" });
  view.rerender(<Profile {...props} reloadKey={1} />);
  await waitFor(() => expect(calls).toBe(2));
  const button = screen.getByRole("button", { name: "Load more reviews" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(request.mock.calls.some(([url]) => url.includes("?offset="))).toBe(false);
  await act(async () => finish(Response.json({ items: [], next_offset: null })));
  expect(screen.queryByText("Review first")).toBeNull();
});

it("does not apply a failed follow from the previously opened profile", async () => {
  let finish!: (value: Response) => void;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "PUT") return new Promise<Response>(resolve => { finish = resolve; });
    return Response.json(url.endsWith("/posts") ? { items: [], next_offset: null }
      : { ...profile, id: url.endsWith("/first") ? "first" : "second", visibility: "public", can_view_posts: true });
  });
  vi.stubGlobal("fetch", request);
  const view = render(<Profile {...props} profileId="first" />);
  fireEvent.click(await screen.findByRole("button", { name: "Follow" }));
  view.rerender(<Profile {...props} profileId="second" />);
  const follow = await screen.findByRole("button", { name: "Follow" });
  expect((follow as HTMLButtonElement).disabled).toBe(false);
  await act(async () => finish(Response.json({ message: "First profile follow failed." }, { status: 503 })));
  expect(screen.queryByText("This profile is unavailable.")).toBeNull();
  expect(screen.getByRole("button", { name: "Follow" })).toBeTruthy();
  expect(changed).not.toHaveBeenCalled();
});
function openMoreActions() {
  fireEvent.click(screen.getByLabelText("More profile actions"));
}

function OwnProfile({ token = props.token }: { token?: string }) {
  const [section, setSection] = useState<ProfileSection>("overview");
  const [panel, setPanel] = useState<ProfileSettingsSection>();
  return <Profile {...props} token={token} activeSection={section} settingsSection={panel} onSectionChange={(next, activePanel) => {
    setSection(next);
    setPanel(activePanel);
  }} />;
}

it("keeps focus on block confirmation after a failed request so it can be retried", async () => {
  let finishBlock!: (response: Response) => void;
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ items: [] }))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finishBlock = resolve; }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);
  const onBlocked = vi.fn();
  render(<ProfileSafetyActions token="token" profileId="other" name="Other Viewer"
    onChanged={vi.fn()} onBlocked={onBlocked} />);
  openMoreActions();
  fireEvent.click(screen.getByRole("button", { name: "Block", exact: true }));
  const confirm = screen.getByRole("button", { name: "Block profile", exact: true });
  confirm.focus();
  fireEvent.click(confirm);
  expect(confirm.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(confirm);
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => finishBlock(Response.json({}, { status: 503 })));
  expect(screen.getByRole("alert").textContent).toContain("Please try again");
  expect(document.activeElement).toBe(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(onBlocked).toHaveBeenCalledOnce());
});

it("refreshes safety caches without redirecting after leaving a pending block", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => options?.method === "PUT"
    ? new Promise<Response>(resolve => { finish = resolve; }) : Response.json({ items: [] })));
  const onBlocked = vi.fn();
  const onChanged = vi.fn();
  const view = render(<ProfileSafetyActions token="token" profileId="other" name="Other Viewer"
    onChanged={onChanged} onBlocked={onBlocked} />);
  fireEvent.click(screen.getByRole("button", { name: "Block", exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Block profile", exact: true }));
  view.unmount();
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(onBlocked).not.toHaveBeenCalled();
  expect(onChanged).toHaveBeenCalledOnce();
});

it("retains the safety list when refreshing fails and lets viewers retry", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ items: [{ target_id: "other", kind: "block", display_name: "Other", handle: "other" }] }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [] })));
  const onChanged = vi.fn();
  const view = render(<ProfileSafetySettings token="old-token" onChanged={onChanged} />);
  await screen.findByRole("button", { name: "Unblock Other" });
  view.rerender(<ProfileSafetySettings token="new-token" onChanged={onChanged} />);
  const retry = await screen.findByRole("button", { name: "Retry account list" });
  expect(screen.getByRole("button", { name: "Unblock Other" })).toBeTruthy();
  fireEvent.click(retry);
  await screen.findByText("You haven’t blocked or muted anyone.");
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["block", "mute"] as const)("refreshes safety caches when %s removal finishes after settings closes", async kind => {
  let finish!: (response: Response) => void;
  const changed = vi.fn();
  const request = vi.fn((_url: string, options?: RequestInit) => options?.method === "DELETE"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(Response.json({ items: [{ target_id: "other", kind, display_name: "Other", handle: "other" }] })));
  vi.stubGlobal("fetch", request);
  const view = render(<ProfileSafetySettings token="token" onChanged={changed} />);
  const remove = await screen.findByRole("button", { name: `${kind === "block" ? "Unblock" : "Unmute"} Other` });
  act(() => { remove.click(); remove.click(); });
  expect(request.mock.calls.filter(([, options]) => options?.method === "DELETE")).toHaveLength(1);
  view.unmount();
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(changed).toHaveBeenCalledOnce();
});

it("aborts an obsolete mute lookup when the account token changes", async () => {
  let finishFirst!: (response: Response) => void;
  const request = vi.fn((_path: string, options: RequestInit) =>
    new Headers(options.headers).get("Authorization") === "Bearer old-token"
      ? new Promise<Response>(resolve => { finishFirst = resolve; })
      : Promise.resolve(Response.json({ items: [{ target_id: "other", kind: "mute" }] })));
  vi.stubGlobal("fetch", request);
  const actions = { profileId: "other", name: "Other Viewer", onChanged: vi.fn(), onBlocked: vi.fn() };
  const view = render(<ProfileSafetyActions {...actions} token="old-token" />);
  openMoreActions();
  const oldSignal = request.mock.calls[0][1].signal;
  view.rerender(<ProfileSafetyActions {...actions} token="new-token" />);
  expect(oldSignal?.aborted).toBe(true);
  await screen.findByRole("button", { name: "Unmute" });
  await act(async () => finishFirst(Response.json({ items: [] })));
  expect(screen.getByRole("button", { name: "Unmute" })).toBeTruthy();
});

it.each([false, true])("keeps a completed mute change when a pre-save token-refresh read arrives late (muted: %s)", async initiallyMuted => {
  let finishRead!: (response: Response) => void;
  let finishWrite!: (response: Response) => void;
  let reads = 0;
  const initial = { items: initiallyMuted ? [{ target_id: "other", kind: "mute" }] : [] };
  vi.stubGlobal("fetch", vi.fn((_path: string, options?: RequestInit) => {
    if (options?.method) return new Promise<Response>(resolve => { finishWrite = resolve; });
    return ++reads === 1 ? Promise.resolve(Response.json(initial))
      : new Promise<Response>(resolve => { finishRead = resolve; });
  }));
  const actions = { profileId: "other", name: "Other Viewer", onChanged: vi.fn(), onBlocked: vi.fn() };
  const view = render(<ProfileSafetyActions {...actions} token="old-token" />);
  openMoreActions();
  const button = await screen.findByRole("button", { name: initiallyMuted ? "Unmute" : "Mute", exact: true });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  view.rerender(<ProfileSafetyActions {...actions} token="new-token" />);
  await waitFor(() => expect(reads).toBe(2));
  await act(async () => finishWrite(new Response(null, { status: 204 })));
  await screen.findByRole("button", { name: initiallyMuted ? "Mute" : "Unmute", exact: true });
  await act(async () => finishRead(Response.json(initial)));
  expect(screen.getByRole("button", { name: initiallyMuted ? "Mute" : "Unmute", exact: true })).toBeTruthy();
  expect(actions.onChanged).toHaveBeenCalledOnce();
});

it.each(["block", "mute"] as const)("does not restore a removed %s from an obsolete settings read", async kind => {
  let finishRead!: (response: Response) => void;
  let finishWrite!: (response: Response) => void;
  let reads = 0;
  const initial = { items: [{ target_id: "other", kind, display_name: "Other", handle: "other" }] };
  vi.stubGlobal("fetch", vi.fn((_path: string, options?: RequestInit) => {
    if (options?.method) return new Promise<Response>(resolve => { finishWrite = resolve; });
    return ++reads === 1 ? Promise.resolve(Response.json(initial))
      : new Promise<Response>(resolve => { finishRead = resolve; });
  }));
  const changed = vi.fn();
  const view = render(<ProfileSafetySettings token="old-token" onChanged={changed} />);
  const label = `${kind === "block" ? "Unblock" : "Unmute"} Other`;
  const remove = await screen.findByRole("button", { name: label });
  view.rerender(<ProfileSafetySettings token="new-token" onChanged={changed} />);
  await waitFor(() => expect(reads).toBe(2));
  fireEvent.click(remove);
  await act(async () => finishWrite(new Response(null, { status: 204 })));
  await screen.findByText("You haven’t blocked or muted anyone.");
  await act(async () => finishRead(Response.json(initial)));
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  expect(changed).toHaveBeenCalledOnce();
});

it("retries mute status and offers Unmute when the profile was already muted", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [{ target_id: "other", kind: "mute" }] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);
  render(<ProfileSafetyActions token="token" profileId="other" name="Other Viewer"
    onChanged={vi.fn()} onBlocked={vi.fn()} />);
  openMoreActions();
  const retry = await screen.findByRole("button", { name: "Retry mute status" });
  expect((screen.getByRole("button", { name: "Mute" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(retry);
  const unmute = await screen.findByRole("button", { name: "Unmute" });
  unmute.focus();
  fireEvent.click(unmute);
  await waitFor(() => expect(request.mock.calls[2]?.[1]?.method).toBe("DELETE"));
  await screen.findByText("Unmuted Other Viewer.");
  expect(screen.getByRole("status").textContent).toBe("Unmuted Other Viewer.");
  expect(document.activeElement).toBe(unmute);
});

function mockApi(failSave = false) {
  let current = { ...profile };
  const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "PATCH" && failSave) return new Response(JSON.stringify({ message: "That handle is taken." }), { status: 409 });
    if (options?.method === "PATCH") current = { ...current, ...JSON.parse(String(options.body)) };
    return Response.json(url.endsWith("/posts") ? { items: [] } : current);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

it("confirms blocking a profile and allows unblocking in settings", async () => {
  const safetyChanged = vi.fn();
  const onOpenProfile = vi.fn();
  let blocked = false;
  const target = { ...profile, id: "other", display_name: "Other Viewer", handle: "other", visibility: "public" };
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/other/block")) {
      blocked = options?.method === "PUT";
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/profile-safety")) {
      return Response.json({ items: blocked ? [{ target_id: "other", kind: "block", display_name: target.display_name, handle: target.handle }] : [] });
    }
    return Response.json(url.endsWith("/posts") ? { items: [] } : target);
  });
  vi.stubGlobal("fetch", request);
  const view = render(<Profile {...props} profileId="other" onOpenProfile={onOpenProfile} onSafetyChanged={safetyChanged} />);
  await screen.findByRole("button", { name: "Follow", exact: true });
  openMoreActions();
  fireEvent.click(await screen.findByRole("button", { name: "Block", exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Block profile", exact: true }));
  await waitFor(() => expect(onOpenProfile).toHaveBeenCalledWith("me"));
  expect(safetyChanged).toHaveBeenCalledOnce();
  view.unmount();
  render(<ProfileSafetySettings token="token" onChanged={safetyChanged} />);
  const unblock = await screen.findByRole("button", { name: "Unblock Other Viewer" });
  unblock.focus();
  fireEvent.click(unblock);
  await screen.findByText("You haven’t blocked or muted anyone.");
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Blocked and muted accounts" }));
  expect(screen.getByRole("status").textContent).toBe("Unblocked Other Viewer.");
  expect(safetyChanged).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.filter(([url]) => url.endsWith("/other/block")).map(([, options]) => options?.method)).toEqual(["PUT", "DELETE"]);
});

it("leaves empty bios blank and opens settings only on request", async () => {
  mockApi(); render(<OwnProfile />);
  await screen.findByRole("button", { name: "Edit profile" });
  expect(screen.queryByText(/Add a short bio|No bio yet/)).toBeNull();
  expect(screen.queryByLabelText("Display name")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit profile" }));
  expect((screen.getByLabelText("Bio") as HTMLTextAreaElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Overview" }));
  expect(screen.queryByLabelText("Display name")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("saves identity and privacy from the same form and updates the header", async () => {
  const fetchMock = mockApi(); render(<OwnProfile />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit profile" }));
  fireEvent.change(screen.getByLabelText("Bio"), { target: { value: "Movie nights" } });
  fireEvent.change(screen.getByLabelText("Profile privacy"), { target: { value: "public" } });
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  await screen.findByText("Movie nights", { selector: ".profile-identity p" });
  expect(screen.getByText("Public", { selector: ".profile-visibility" })).toBeTruthy();
  expect(screen.getByText("Profile saved.")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  const patches = fetchMock.mock.calls.filter(([, options]) => options?.method === "PATCH");
  expect(patches.map(([url]) => new URL(url, "http://localhost").pathname)).toEqual(["/api/me/profile", "/api/me/profile/visibility"]);
  expect(patches.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
    { display_name: "Raif", handle: "RaifR", bio: "Movie nights" },
    { visibility: "public" },
  ]);
});

it("keeps edits open when saving fails", async () => {
  mockApi(true); render(<OwnProfile />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit profile" }));
  fireEvent.change(screen.getByLabelText("Bio"), { target: { value: "Keep my draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  expect((await screen.findByRole("alert")).textContent).toContain("taken");
  expect((screen.getByLabelText("Bio") as HTMLTextAreaElement).value).toBe("Keep my draft");
  expect(changed).not.toHaveBeenCalled();
});

it("only retries the unsaved fields after a partial failure", async () => {
  let current = { ...profile };
  let privacyAttempts = 0;
  const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "PATCH") {
      if (url.endsWith("/visibility") && ++privacyAttempts === 1) {
        return Response.json({ message: "Privacy could not be updated." }, { status: 503 });
      }
      current = { ...current, ...JSON.parse(String(options.body)) };
    }
    return Response.json(url.endsWith("/posts") ? { items: [] } : current);
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<OwnProfile />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit profile" }));
  fireEvent.change(screen.getByLabelText("Bio"), { target: { value: "Movie nights" } });
  fireEvent.change(screen.getByLabelText("Profile privacy"), { target: { value: "public" } });
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Some changes were saved.");
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await screen.findByText("Profile saved.");
  expect(fetchMock.mock.calls.filter(([, options]) => options?.method === "PATCH").map(([url]) => new URL(url, "http://localhost").pathname))
    .toEqual(["/api/me/profile", "/api/me/profile/visibility", "/api/me/profile/visibility"]);
});

it.each(["identity", "privacy"])("serializes the combined profile form while %s is pending", async field => {
  let finish!: (response: Response) => void;
  const request = vi.fn((_url: string, _options?: RequestInit) => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  render(<ProfileEditor token="token" profile={profile} onSaved={changed} />);
  if (field === "identity") fireEvent.change(screen.getByLabelText("Bio"), { target: { value: "Keep this draft" } });
  else fireEvent.change(screen.getByLabelText("Profile privacy"), { target: { value: "public" } });
  const submit = screen.getByRole("button", { name: "Save profile" });
  submit.focus();
  act(() => { submit.click(); submit.click(); });
  expect(request).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Bio").matches(":disabled")).toBe(true);
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  await act(async () => finish(Response.json({ message: "Retry this save." }, { status: 503 })));
  expect((await screen.findByRole("alert")).textContent).toContain("Retry this save");
  if (field === "identity") expect((screen.getByLabelText("Bio") as HTMLTextAreaElement).value).toBe("Keep this draft");
  expect(document.activeElement).toBe(submit);
  expect(changed).not.toHaveBeenCalled();
});

it("finishes the submitted privacy change when the editor closes during a save", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn((url: string, _options?: RequestInit) => url.endsWith("/visibility")
    ? Promise.resolve(new Response(null, { status: 204 }))
    : new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  const persisted = vi.fn();
  const view = render(<ProfileEditor token="token" profile={profile} onSaved={changed} onPersisted={persisted} />);
  fireEvent.change(screen.getByLabelText("Bio"), { target: { value: "Save the identity first" } });
  fireEvent.change(screen.getByLabelText("Profile privacy"), { target: { value: "public" } });
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  view.unmount();
  await act(async () => finish(Response.json({ ...profile, bio: "Save the identity first" })));
  expect(request).toHaveBeenCalledTimes(2);
  expect(String(request.mock.calls[1][0])).toContain("/visibility");
  expect(new Headers(request.mock.calls[1][1]?.headers).get("Authorization")).toBe("Bearer token");
  expect(persisted).toHaveBeenCalledOnce();
  expect(changed).not.toHaveBeenCalled();
});

it("keeps an open profile draft when the same viewer receives a refreshed token", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (new Headers(options?.headers).get("Authorization") === "Bearer refreshed" && !options?.method) {
      return new Promise<Response>(resolve => { finish = resolve; });
    }
    return Response.json(url.endsWith("/posts") ? { items: [] } : profile);
  });
  vi.stubGlobal("fetch", request);
  const view = render(<OwnProfile />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit profile" }));
  fireEvent.change(screen.getByLabelText("Bio"), { target: { value: "Do not lose this draft" } });
  view.rerender(<OwnProfile token="refreshed" />);
  expect((screen.getByLabelText("Bio") as HTMLTextAreaElement).value).toBe("Do not lose this draft");
  await act(async () => finish(Response.json(profile)));
  expect((screen.getByLabelText("Bio") as HTMLTextAreaElement).value).toBe("Do not lose this draft");
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  const save = request.mock.calls.find(([, options]) => options?.method === "PATCH");
  expect(new Headers(save?.[1]?.headers).get("Authorization")).toBe("Bearer refreshed");
});

it("hides the old viewer's private profile data immediately when switching accounts", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (new Headers(options?.headers).get("Authorization") === "Bearer second-token") {
      return new Promise<Response>(resolve => { finish = resolve; });
    }
    return Response.json(url.endsWith("/posts") ? { items: [review("private")] }
      : { ...profile, id: "other", bio: "Private follower bio", can_view_posts: true });
  }));
  const view = render(<Profile {...props} profileId="other" />);
  await screen.findByText("Review private");
  view.rerender(<Profile {...props} profileId="other" viewerId="second-viewer" token="second-token" />);
  expect(screen.queryByText("Review private")).toBeNull();
  expect(screen.queryByText("Private follower bio")).toBeNull();
  await act(async () => finish(Response.json({ ...profile, id: "other", can_view_posts: false })));
  expect(screen.getByRole("heading", { name: "This profile is private." })).toBeTruthy();
});

it("shows a private profile identity without requesting protected posts or displaying hidden details", async () => {
  const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/posts")
    ? { message: "This profile is private." }
    : { ...profile, id: "other", display_name: "Maya", handle: "maya.watches", bio: "Hidden bio", can_view_posts: false }), { status: url.endsWith("/posts") ? 403 : 200 }));
  vi.stubGlobal("fetch", fetchMock);
  render(<Profile {...props} profileId="other" />);
  expect(await screen.findByRole("heading", { name: "Maya", exact: true })).toBeTruthy();
  expect(screen.getByText("@maya.watches")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "This profile is private." })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Request to follow" })).toBeTruthy();
  expect(screen.queryByText("Hidden bio")).toBeNull();
  expect(screen.queryByLabelText("Profile statistics")).toBeNull();
  expect(screen.queryByRole("button", { name: /followers|following/i })).toBeNull();
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/posts"))).toBe(false);
});

it.each([
  { profileId: "me", direction: "followers", label: "Followers", visibility: "private" },
  { profileId: "other", direction: "following", label: "Following", visibility: "public" },
])("opens $direction on profile $profileId and navigates to a listed account", async ({
  profileId, direction, label, visibility,
}) => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith(`/connections/${direction}?offset=0`)) {
      return new Response(JSON.stringify({
        items: [{ user_id: "maya", display_name: "Maya", handle: "maya.watches" }],
        next_offset: 30,
      }));
    }
    if (url.endsWith(`/connections/${direction}?offset=30`)) {
      return new Response(JSON.stringify({
        items: [{ user_id: "sam", display_name: "Sam", handle: "sam.watches" }],
        next_offset: null,
      }));
    }
    return new Response(JSON.stringify(url.endsWith("/posts") ? { items: [] }
      : { ...profile, id: profileId, visibility, follower_count: 31, following_count: 31 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<Profile {...props} profileId={profileId} />);
  const count = await screen.findByRole("button", { name: `31 ${label}` });
  expect(fetchMock.mock.calls.some(([url]) => url.includes("/connections/"))).toBe(false);
  fireEvent.click(count);
  expect(screen.getByRole("dialog", { name: label })).toBeTruthy();
  expect(await screen.findByRole("button", { name: /maya.watches/i })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  fireEvent.click(await screen.findByRole("button", { name: /sam.watches/i }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(props.onOpenProfile).toHaveBeenCalledWith("sam");
});

it.each(["followers", "following"])("keeps the %s dialog open through token renewal but hides it on account change", async direction => {
  const label = direction === "followers" ? "Followers" : "Following";
  const request = vi.fn(async (url: string, _options?: RequestInit) => {
    if (url.includes("/connections/")) return Response.json({ items: [{ user_id: "sam", display_name: "Sam", handle: "sam.watches" }], next_offset: null });
    return Response.json(url.endsWith("/posts") ? { items: [] }
      : { ...profile, id: url.includes("/profiles/other") ? "other" : "me", follower_count: 1, following_count: 1 });
  });
  vi.stubGlobal("fetch", request);
  const view = render(<Profile {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: `1 ${label}` }));
  const dialog = screen.getByRole("dialog", { name: label });
  const account = await screen.findByRole("button", { name: /sam.watches/i });
  account.focus();
  view.rerender(<Profile {...props} token="renewed-token" />);
  expect(screen.getByRole("dialog", { name: label })).toBe(dialog);
  expect(document.activeElement).toBe(account);
  await waitFor(() => expect(request.mock.calls.some(([url, options]) => url.includes("/connections/")
    && new Headers(options?.headers).get("Authorization") === "Bearer renewed-token")).toBe(true));
  view.rerender(<Profile {...props} token="other-token" viewerId="other" />);
  expect(screen.queryByRole("dialog", { name: label })).toBeNull();
  await screen.findByRole("button", { name: `1 ${label}` });
  expect(screen.queryByRole("dialog", { name: label })).toBeNull();
});

it("shows private profile posts to approved followers", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/posts") ? { items: [] }
    : { ...profile, id: "other", bio: "Movie nights", viewer_follows: true, can_view_posts: true }))));
  render(<Profile {...props} profileId="other" />);
  expect(await screen.findByText("No reviews yet.")).toBeTruthy();
  expect(screen.getByText("Movie nights")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "This profile is private." })).toBeNull();
});

it("can cancel a pending private follow request", async () => {
  let requested = true;
  const fetchMock = vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === "DELETE") { requested = false; return new Response(null, { status: 204 }); }
    return new Response(JSON.stringify({ ...profile, id: "other", viewer_requested: requested, can_view_posts: false }));
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<Profile {...props} profileId="other" />);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel request" }));
  expect(await screen.findByRole("button", { name: "Request to follow" })).toBeTruthy();
  expect(fetchMock.mock.calls.some(([url, options]) => url.endsWith("/follow") && options?.method === "DELETE")).toBe(true);
});


it.each(["block", "mute"])("clears an obsolete safety-list error after a successful %s removal", async kind => {
  const entry = { target_id: "other", kind, display_name: "Other", handle: "other" };
  let finish!: (response: Response) => void;
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "DELETE") return new Promise<Response>(resolve => { finish = resolve; });
    return Promise.resolve(++reads === 1 ? Response.json({ items: [entry] })
      : Response.json({ message: "Temporary outage" }, { status: 503 }));
  }));
  const changed = vi.fn();
  const view = render(<ProfileSafetySettings token="first" onChanged={changed} />);
  fireEvent.click(await screen.findByRole("button", { name: `${kind === "block" ? "Unblock" : "Unmute"} Other` }));
  view.rerender(<ProfileSafetySettings token="renewed" onChanged={changed} />);
  await screen.findByRole("alert");
  await act(async () => finish(new Response(null, { status: 204 })));
  await screen.findByText(`${kind === "block" ? "Unblocked" : "Unmuted"} Other.`);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry account list" })).toBeNull();
  expect(changed).toHaveBeenCalledOnce();
});
