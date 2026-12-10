// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import Account from "../src/components/Account";
import { usesOnlyExternalSignIn } from "../src/data/googleAuth";

const google = vi.hoisted(() => ({ enabled: true, signIn: vi.fn() }));
vi.mock("../src/data/auth", () => ({ supabase: { auth: { signInWithPassword: vi.fn(), signUp: vi.fn(), updateUser: vi.fn() } } }));
vi.mock("../src/data/googleAuth", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/data/googleAuth")>()),
  get googleSignInEnabled() { return google.enabled; },
  signInWithGoogle: google.signIn,
}));

const callbacks = { onClearCallbackError: vi.fn(), onRecoveryComplete: vi.fn(), onDeleted: vi.fn(), onSignedIn: vi.fn() };
const session = (providers: string[]) => ({
  user: { id: "viewer", email: "viewer@example.test", app_metadata: { provider: providers[0], providers } },
  access_token: "token",
}) as unknown as Session;
const signedOut = () => render(<Account {...callbacks} session={null} recovery={false} callbackError={null} />);
const settings = (providers: string[]) =>
  render(<Account {...callbacks} session={session(providers)} recovery={false} callbackError={null} />);

beforeEach(() => { google.enabled = true; google.signIn.mockReset().mockResolvedValue({ error: null }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("offers Google on sign-in and sign-up, but not on password reset", () => {
  signedOut();
  expect(screen.getByRole("button", { name: /Continue with Google/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create account", exact: true }));
  expect(screen.getByRole("button", { name: /Continue with Google/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
  expect(screen.queryByRole("button", { name: /Continue with Google/ })).toBeNull();
});

it("hides the Google button until it is enabled", () => {
  google.enabled = false;
  signedOut();
  expect(screen.queryByRole("button", { name: /Continue with Google/ })).toBeNull();
});

it("starts Google sign-in once and stays busy while the browser leaves", async () => {
  let finish!: (value: { error: null }) => void;
  google.signIn.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  signedOut();
  const button = screen.getByRole("button", { name: /Continue with Google/ });
  act(() => { button.click(); button.click(); });
  expect(google.signIn).toHaveBeenCalledOnce();
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await act(async () => finish({ error: null }));
  expect(button.getAttribute("aria-disabled")).toBe("true");
});

it("reports a Google sign-in that cannot start and allows a retry", async () => {
  google.signIn.mockResolvedValueOnce({ error: new Error("Unsupported provider: provider is not enabled") });
  signedOut();
  const button = screen.getByRole("button", { name: /Continue with Google/ });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("provider is not enabled");
  expect(button.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(button);
  expect(google.signIn).toHaveBeenCalledTimes(2);
});

it("detects accounts that only sign in with an external provider", () => {
  expect(usesOnlyExternalSignIn({ app_metadata: { providers: ["google"] } })).toBe(true);
  expect(usesOnlyExternalSignIn({ app_metadata: { providers: ["email", "google"] } })).toBe(false);
  expect(usesOnlyExternalSignIn({ app_metadata: { providers: [] } })).toBe(false);
  expect(usesOnlyExternalSignIn({ app_metadata: {} })).toBe(false);
  expect(usesOnlyExternalSignIn(null)).toBe(false);
});

it("keeps the password confirmation for password accounts", () => {
  settings(["email"]);
  expect(screen.getByLabelText("Current password")).toBeTruthy();
});

it("deletes a Google-only account without a password", async () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  settings(["google"]);
  expect(screen.queryByLabelText("Current password")).toBeNull();
  const remove = screen.getByRole("button", { name: "Permanently delete account" }) as HTMLButtonElement;
  expect(remove.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
  expect(remove.disabled).toBe(false);
  fireEvent.click(remove);
  await waitFor(() => expect(callbacks.onDeleted).toHaveBeenCalledOnce());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toMatch(/\/api\/me$/);
  expect(init.method).toBe("DELETE");
  expect(JSON.parse(String(init.body))).toEqual({});
});

it("asks a Google-only account to sign in again when its sign-in is too old", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    error: "reauthentication_required",
    message: "For your security, sign in with Google again, then delete your account within 10 minutes.",
  }), { status: 401, headers: { "Content-Type": "application/json" } })));
  settings(["google"]);
  fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
  fireEvent.click(screen.getByRole("button", { name: "Permanently delete account" }));
  expect((await screen.findByRole("alert")).textContent).toContain("sign in with Google again");
  expect(callbacks.onDeleted).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign in with Google again" }));
  expect(google.signIn).toHaveBeenCalledOnce();
});
