// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import Account from "../src/components/Account";

const auth = vi.hoisted(() => ({
  signOut: vi.fn(), signInWithPassword: vi.fn(), signUp: vi.fn(), resetPasswordForEmail: vi.fn(), updateUser: vi.fn(), resend: vi.fn(),
}));
vi.mock("../src/data/auth", () => ({ supabase: { auth } }));
const callbacks = { onClearCallbackError: vi.fn(), onRecoveryComplete: vi.fn(), onDeleted: vi.fn(), onSignedIn: vi.fn() };
const session = (id: string) => ({ user: { id, email: `${id}@example.test` }, access_token: id }) as Session;

beforeEach(() => Object.values(auth).forEach(request => request.mockReset().mockResolvedValue({ error: null })));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each([
  ["signin", "signInWithPassword", "Sign in"],
  ["signup", "signUp", "Create account"],
  ["reset", "resetPasswordForEmail", "Send reset link"],
  ["recovery", "updateUser", "Update password"],
] as const)("serializes %s requests and retains the pending submit focus", async (mode, method, label) => {
  let finish!: (result: { error: null }) => void;
  auth[method].mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<Account {...callbacks} session={mode === "recovery" ? session("a") : null}
    recovery={mode === "recovery"} callbackError={null} />);
  if (mode === "signup") fireEvent.click(screen.getByRole("button", { name: "Create account", exact: true }));
  if (mode === "reset") fireEvent.click(screen.getByRole("button", { name: "Forgot password?", exact: true }));
  if (mode !== "recovery") fireEvent.change(screen.getByLabelText("Email"), { target: { value: "viewer@example.test" } });
  if (mode !== "reset") fireEvent.change(screen.getByLabelText("Password"), { target: { value: "Local test draft 2026" } });
  const field = screen.getByLabelText(mode === "recovery" ? "Password" : "Email");
  const form = field.closest("form")!;
  const submit = within(form).getByRole("button", { name: label, exact: true });
  field.focus();
  act(() => { fireEvent.submit(form); fireEvent.submit(form); });
  expect(auth[method]).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(submit);
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  expect(field.matches(":disabled")).toBe(true);
  if (mode === "recovery") {
    const cancel = screen.getByRole("button", { name: "Cancel and sign out" });
    expect(cancel.matches(":disabled")).toBe(true);
    fireEvent.click(cancel);
    expect(auth.signOut).not.toHaveBeenCalled();
  } else {
    expect((screen.getByRole("button", { name: mode === "reset" ? "Back to sign in" : "Forgot password?" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Resend confirmation" }));
    expect(auth.resend).not.toHaveBeenCalled();
  }
  await act(async () => finish({ error: null }));
  if (mode === "recovery") expect(callbacks.onRecoveryComplete).toHaveBeenCalledOnce();
  else await waitFor(() => expect(submit.getAttribute("aria-disabled")).toBe("false"));
  if (mode === "signin") expect(callbacks.onSignedIn).toHaveBeenCalledOnce();
});

it("prevents resend and sign-in from overlapping and retains retry focus", async () => {
  let finish!: (result: { error: Error }) => void;
  auth.resend.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<Account {...callbacks} session={null} recovery={false} callbackError={null} />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "viewer@example.test" } });
  const resend = screen.getByRole("button", { name: "Resend confirmation" });
  resend.focus();
  act(() => {
    resend.click(); resend.click();
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
  });
  expect(auth.resend).toHaveBeenCalledOnce();
  expect(auth.signInWithPassword).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(resend);
  await act(async () => finish({ error: new Error("Try confirmation again.") }));
  expect((await screen.findByRole("alert")).textContent).toBe("Try confirmation again.");
  expect(document.activeElement).toBe(resend);
  expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("viewer@example.test");
});

it("does not finish a new account's recovery when an obsolete update completes", async () => {
  let finish!: (result: { error: null }) => void;
  auth.updateUser.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const view = render(<Account key="a" {...callbacks} session={session("a")} recovery callbackError={null} />);
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "First local draft" } });
  fireEvent.submit(screen.getByLabelText("Password").closest("form")!);
  view.rerender(<Account key="b" {...callbacks} session={session("b")} recovery callbackError={null} />);
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "Second local draft" } });
  await act(async () => finish({ error: null }));
  expect(callbacks.onRecoveryComplete).not.toHaveBeenCalled();
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("Second local draft");
  expect(screen.getByRole("heading", { name: "Choose a new password" })).toBeTruthy();
});

it.each(["email", "password"] as const)("scopes a pending credential %s change to its account", async field => {
  let finish!: (result: { error: null }) => void;
  auth.updateUser.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const view = render(<Account {...callbacks} session={session("a")} recovery={false} callbackError={null} />);
  const input = screen.getByLabelText(`New ${field}`);
  fireEvent.change(input, { target: { value: field === "email" ? "first@example.test" : "First local draft" } });
  const form = input.closest("form")!;
  const submit = within(form).getByRole("button", { name: `Change ${field}` });
  input.focus();
  act(() => { fireEvent.submit(form); fireEvent.submit(form); });
  expect(auth.updateUser).toHaveBeenCalledOnce();
  expect(input.matches(":disabled")).toBe(true);
  expect(document.activeElement).toBe(submit);
  view.rerender(<Account {...callbacks} session={session("b")} recovery={false} callbackError={null} />);
  const nextInput = screen.getByLabelText(`New ${field}`) as HTMLInputElement;
  const nextDraft = field === "email" ? "second@example.test" : "Second local draft";
  fireEvent.change(nextInput, { target: { value: nextDraft } });
  await act(async () => finish({ error: null }));
  expect(nextInput.value).toBe(nextDraft);
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps a failed reset request retryable with its email intact", async () => {
  auth.resetPasswordForEmail.mockResolvedValueOnce({ error: new Error("Reset is unavailable.") });
  render(<Account {...callbacks} session={null} recovery={false} callbackError={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "viewer@example.test" } });
  const submit = screen.getByRole("button", { name: "Send reset link" });
  submit.focus();
  fireEvent.click(submit);
  expect((await screen.findByRole("alert")).textContent).toBe("Reset is unavailable.");
  expect(document.activeElement).toBe(submit);
  fireEvent.click(submit);
  await screen.findByText("If the account exists, check your email for a password reset link.");
  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(2);
});

it("can abandon recovery without signing out other devices", async () => {
  render(<Account {...callbacks} session={session("a")} recovery callbackError={null} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel and sign out" })));
  expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  expect(callbacks.onRecoveryComplete).not.toHaveBeenCalled();
});
