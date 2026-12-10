// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import CatalogSearch from "../src/components/CatalogSearch";
import { clearCatalogCache } from "../src/data/catalogCache";

afterEach(() => { cleanup(); clearCatalogCache(); vi.unstubAllGlobals(); });

const profile = (n: number, extra: object = {}) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, display_name: `Maya ${n}`, handle: `maya_${n}`, bio: "",
  post_count: 0, follower_count: 0, following_count: 0, viewer_follows: false, visibility: "public", ...extra,
});

function stubFetch(users: object[] | "fail" = [profile(1)]) {
  const request = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/api/profiles?")) {
      return users === "fail" ? Response.json({}, { status: 503 }) : Response.json({ items: users });
    }
    if (path.includes("/people/search")) return Response.json({ items: [], page: 1, total_pages: 1 });
    return Response.json({ items: [{ id: 7, name: "Maya Movie", media_type: "movie" }], page: 1, total_pages: 1 });
  });
  vi.stubGlobal("fetch", request);
  return request;
}
const profileCalls = (request: ReturnType<typeof stubFetch>) =>
  request.mock.calls.map(([input]) => String(input)).filter(path => path.includes("/api/profiles?"));

it("shows matching users above titles in the All results", async () => {
  const request = stubFetch([profile(1, { viewer_follows: true }), profile(2, { visibility: "private" })]);
  render(<CatalogSearch token="session-token" externalQuery=" maya " />);
  const users = await screen.findByRole("region", { name: "Users" });
  const first = within(users).getByRole("link", { name: /Maya 1/ });
  expect(first.getAttribute("href")).toBe("#/profile/00000000-0000-4000-8000-000000000001");
  expect(first.textContent).toContain("@maya_1 · Following");
  expect(within(users).getByText(/@maya_2 · Private/)).toBeTruthy();
  expect(await screen.findByText("Maya Movie")).toBeTruthy();
  expect(within(users).queryByRole("button", { name: "See all users" })).toBeNull();
  const [call] = profileCalls(request);
  expect(call).toContain("q=maya");
  expect(call).toContain("limit=5");
  const [, options] = request.mock.calls.find(([input]) => String(input).includes("/api/profiles?"))!;
  expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer session-token");
});

it("previews four users and links to the full user list", async () => {
  stubFetch([1, 2, 3, 4, 5].map(n => profile(n)));
  const onViewChange = vi.fn();
  render(<CatalogSearch token="session-token" externalQuery="maya" onViewChange={onViewChange} />);
  const users = await screen.findByRole("region", { name: "Users" });
  await screen.findByText("Maya Movie");
  expect(within(users).getAllByRole("link")).toHaveLength(4);
  fireEvent.click(within(users).getByRole("button", { name: "See all users" }));
  expect(onViewChange).toHaveBeenCalledWith(1, "user");
});

it("searches only users under the Users filter", async () => {
  const request = stubFetch([1, 2, 3, 4, 5].map(n => profile(n)));
  render(<CatalogSearch token="session-token" externalQuery="maya" externalFilter="user" />);
  const users = await screen.findByRole("region", { name: "Users" });
  expect(within(users).getAllByRole("link")).toHaveLength(5);
  expect(screen.getByText("5 users for “maya”.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Users" }).getAttribute("aria-pressed")).toBe("true");
  expect(request.mock.calls.map(([input]) => String(input)).every(path => path.includes("/api/profiles?"))).toBe(true);
  expect(profileCalls(request)[0]).toContain("limit=20");
});

it("says when no users match", async () => {
  stubFetch([]);
  render(<CatalogSearch token="session-token" externalQuery="nobody" externalFilter="user" />);
  expect(await screen.findByText("No users match “nobody”.")).toBeTruthy();
});

it("does not show an empty users section in All results", async () => {
  stubFetch([]);
  render(<CatalogSearch token="session-token" externalQuery="maya" />);
  await screen.findByText("Maya Movie");
  expect(screen.queryByRole("region", { name: "Users" })).toBeNull();
});

it("retries a failed user search", async () => {
  let fail = true;
  const request = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/profiles?")) {
      return fail ? Response.json({}, { status: 503 }) : Response.json({ items: [profile(1)] });
    }
    return Response.json({ items: [], page: 1, total_pages: 1 });
  });
  vi.stubGlobal("fetch", request);
  render(<CatalogSearch token="session-token" externalQuery="maya" externalFilter="user" />);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Users couldn’t be loaded.");
  fail = false;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("link", { name: /Maya 1/ })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("asks guests to sign in instead of searching users", async () => {
  const request = stubFetch();
  render(<CatalogSearch token={null} externalQuery="maya" externalFilter="user" />);
  expect(await screen.findByRole("link", { name: "Sign in" })).toBeTruthy();
  render(<CatalogSearch token={null} externalQuery="maya" />);
  await screen.findByText("Maya Movie");
  expect(profileCalls(request)).toHaveLength(0);
});

it("skips users on later title pages", async () => {
  const request = stubFetch();
  render(<CatalogSearch token="session-token" externalQuery="maya" externalPage={2} />);
  await screen.findByText("Maya Movie");
  expect(profileCalls(request)).toHaveLength(0);
});

it("clears the title loading state when switching to Users mid-search", async () => {
  const request = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = String(input);
    if (path.includes("/api/profiles?")) return Response.json({ items: [profile(1)] });
    return new Promise<Response>((_, reject) => {
      options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
    });
  });
  vi.stubGlobal("fetch", request);
  const view = render(<CatalogSearch token="session-token" externalQuery="maya" />);
  expect(await screen.findByLabelText("Loading search results…")).toBeTruthy();
  view.rerender(<CatalogSearch token="session-token" externalQuery="maya" externalFilter="user" />);
  expect(await screen.findByText("1 user for “maya”.")).toBeTruthy();
  expect(screen.queryByLabelText("Loading search results…")).toBeNull();
  expect(screen.getByRole("button", { name: "All" }).hasAttribute("disabled")).toBe(false);
});
