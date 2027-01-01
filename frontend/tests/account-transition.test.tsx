// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import { afterEach, expect, it, vi } from "vitest";
import App from "../src/App";

const mocks = vi.hoisted(() => ({
  authChanged: null as ((event: string, session: Session | null) => void) | null,
  api: vi.fn(),
}));

vi.mock("../src/data/auth", () => ({
  authCallbackError: null,
  supabase: { auth: {
    onAuthStateChange: vi.fn((callback) => {
      mocks.authChanged = callback;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    }),
    signOut: vi.fn(),
  } },
}));
vi.mock("../src/data/api", async importOriginal => ({
  ...await importOriginal<typeof import("../src/data/api")>(), api: mocks.api,
}));

const session = { user: { id: "test-user" }, access_token: "test-token" } as Session;

afterEach(() => { cleanup(); vi.useRealTimers(); mocks.api.mockReset(); mocks.authChanged = null; });

it("shows a branded status while the verification session and setup status load", async () => {
  let resolveSetup!: (value: { setup_complete: boolean }) => void;
  mocks.api.mockReturnValue(new Promise(resolve => { resolveSetup = resolve; }));
  render(<App />);
  expect(screen.getByRole("status").textContent).toContain("Getting your account ready");
  expect(screen.getByRole("img", { name: "OdinStream" })).toBeTruthy();
  act(() => mocks.authChanged!("SIGNED_IN", session));
  expect(screen.getByRole("status").textContent).toContain("Getting your account ready");
  await act(async () => resolveSetup({ setup_complete: false }));
  expect(await screen.findByRole("heading", { name: "Set up your profile" })).toBeTruthy();
  expect(screen.queryByText("Checking account setup…")).toBeNull();
});

it("lets a failed setup check retry and resume onboarding", async () => {
  vi.useFakeTimers();
  let failSetup!: (reason: Error) => void;
  mocks.api.mockReturnValueOnce(new Promise((_, reject) => { failSetup = reject; }))
    .mockResolvedValueOnce({ setup_complete: false });
  render(<App />);
  act(() => vi.advanceTimersByTime(4_000));
  expect(screen.queryByText("Waking up the server…")).toBeNull();
  act(() => mocks.authChanged!("SIGNED_IN", session));
  act(() => vi.advanceTimersByTime(3_999));
  expect(screen.queryByText("Waking up the server…")).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("heading", { name: "Waking up the server…" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Explore the demo in a new tab" }).getAttribute("href")).toBe("/?demo=1#/home");
  await act(async () => failSetup(new Error("Offline")));
  expect(screen.getByRole("heading", { name: "We couldn’t open your account" })).toBeTruthy();
  vi.useRealTimers();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(await screen.findByRole("heading", { name: "Set up your profile" })).toBeTruthy();
  expect(mocks.api).toHaveBeenCalledTimes(2);
});

it("keeps the public demo usable during a cold Home load and retries the failed catalog request", async () => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/#/home");
  let fail!: (error: Error) => void;
  let tries = 0;
  mocks.api.mockImplementation(async path => {
    if (path !== "/api/catalog/home-picks") return { items: [] };
    if (++tries === 1) return new Promise((_, reject) => { fail = reject; });
    return { items: [{ name: "Back online", id: 7, media_type: "movie", overview: "", poster_path: null }] };
  });
  render(<App />);
  await act(async () => mocks.authChanged!("INITIAL_SESSION", null));
  const demo = screen.getByRole("link", { name: "Try the demo" });
  expect(demo.getAttribute("href")).toBe("/?demo=1#/home");
  expect(screen.getByRole("link", { name: "Watch the tour" }).getAttribute("href")).toBe("/tour.html");
  expect(screen.queryByRole("status", { name: "Waking up the server…" })).toBeNull();
  act(() => vi.advanceTimersByTime(4_000));
  expect(screen.getByRole("status", { name: "Waking up the server…" })).toBeTruthy();
  await act(async () => fail(new Error("Try again.")));
  expect(screen.getByRole("link", { name: "Try the demo" })).toBe(demo);
  expect(screen.getAllByRole("link", { name: "Sign in" })).toHaveLength(1);
  expect(screen.queryByText("No matching titles yet.")).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry picks" })));
  expect(screen.getByRole("link", { name: "Preview Back online" })).toBeTruthy();
  expect(tries).toBe(2);
});

it("keeps the setup step on token refresh and opens Home after completion", async () => {
  window.location.hash = "#/account";
  mocks.api.mockImplementation(async (path, _token, options) => {
    if (path === "/api/me/setup") return { setup_complete: options?.method === "PUT" };
    if (path === "/api/me/profile") return { id: "test-user", display_name: "Jack", handle: "Jack" };
    return { items: [], next_offset: null, favorite_genres: [], streaming_services: [] };
  });
  render(<App />);
  act(() => mocks.authChanged!("SIGNED_IN", session));
  const username = await screen.findByLabelText("Username (required)");
  fireEvent.change(username, { target: { value: "Jack" } });
  fireEvent.click(screen.getByRole("radio", { name: /^Private/ }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await act(async () => mocks.authChanged!("TOKEN_REFRESHED", { ...session, access_token: "refreshed-token" }));
  expect(screen.getByRole("heading", { name: "Your streaming services" })).toBeTruthy();
  for (let step = 2; step <= 5; step++) {
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  }
  await screen.findByRole("heading", { name: "Home" });
  expect(window.location.hash).toMatch(/^#\/home(?:\?|$)/);
});

it("keeps the new account's onboarding when the old account's save finishes", async () => {
  let finishFirst!: (value: { setup_complete: boolean }) => void;
  mocks.api.mockImplementation(async (path, token, options) => {
    if (path === "/api/me/setup" && options?.method === "PUT" && token === "test-token") {
      return new Promise(resolve => { finishFirst = resolve; });
    }
    if (path === "/api/me/setup") return { setup_complete: false };
    return { items: [], next_offset: null };
  });
  render(<App />);
  act(() => mocks.authChanged!("SIGNED_IN", session));
  fireEvent.change(await screen.findByLabelText("Username (required)"), { target: { value: "FirstViewer" } });
  fireEvent.click(screen.getByRole("radio", { name: /^Private/ }));
  fireEvent.click(screen.getByRole("button", { name: "Finish setup now" }));
  await act(async () => mocks.authChanged!("SIGNED_IN", {
    ...session, access_token: "second-token", user: { ...session.user, id: "second-user" },
  }));
  const username = await screen.findByLabelText("Username (required)");
  expect((username as HTMLInputElement).value).toBe("");
  await act(async () => finishFirst({ setup_complete: true }));
  expect(await screen.findByRole("heading", { name: "Set up your profile" })).toBeTruthy();
  expect((screen.getByLabelText("Username (required)") as HTMLInputElement).value).toBe("");
});

it("gives an unusable confirmation link a recovery path instead of opening Home", async () => {
  window.history.replaceState(null, "", "/?code=expired");
  mocks.api.mockResolvedValue({ items: [] });
  render(<App />);
  await act(async () => mocks.authChanged!("INITIAL_SESSION", null));
  expect(await screen.findByText(/same browser where you requested it/)).toBeTruthy();
  expect(window.location.search).toBe("");
  expect(window.location.hash).toBe("#/account");
  expect(screen.getByRole("button", { name: "Forgot password?" })).toBeTruthy();
});

it("clears the recovery password draft when a different account becomes active", async () => {
  mocks.api.mockImplementation(async path => path === "/api/me/setup" ? { setup_complete: true }
    : path === "/api/me/profile" ? { id: "test-user", display_name: "Viewer", handle: "viewer" }
      : { items: [], next_offset: null });
  render(<App />);
  await act(async () => mocks.authChanged!("PASSWORD_RECOVERY", session));
  fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "first-account-draft" } });
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.getByRole("button", { name: "Cancel and sign out" })).toBeTruthy();
  await act(async () => mocks.authChanged!("PASSWORD_RECOVERY", {
    ...session, access_token: "second-token", user: { ...session.user, id: "second-user" },
  }));
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
});

it("gives settings sections distinct identities and retains credential drafts on token refresh", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    window.location.hash = "#/profile/me/settings/account";
    mocks.api.mockImplementation(async path => path === "/api/me/setup" ? { setup_complete: true }
      : path === "/api/me/profile" ? { id: "test-user", display_name: "Viewer", handle: "viewer", bio: "",
        visibility: "public", post_count: 0, follower_count: 0, following_count: 0 }
        : { items: [], next_offset: null });
    render(<App />);
    await act(async () => mocks.authChanged!("SIGNED_IN", session));
    const email = await screen.findByLabelText("New email");
    fireEvent.change(email, { target: { value: "draft@example.test" } });
    await act(async () => mocks.authChanged!("TOKEN_REFRESHED", { ...session, access_token: "refreshed-token" }));
    expect((await screen.findByLabelText("New email") as HTMLInputElement).value).toBe("draft@example.test");
    expect(errors.mock.calls.filter(call => String(call[0]).includes("same key"))).toEqual([]);
  } finally {
    errors.mockRestore();
  }
});
