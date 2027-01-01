// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
vi.mock("@supabase/supabase-js", () => ({
  AuthClient: class {
    constructor(options: unknown) { create(options); }
  },
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("VITE_SUPABASE_URL", "https://test-project.example.invalid/");
  vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "public-test-key");
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.unstubAllEnvs();
  create.mockReset();
});

it("leaves the connected session untouched in the demo", async () => {
  window.history.replaceState(null, "", "/?demo=1#/home");
  const auth = await import("../src/data/auth");
  expect(auth.authStartup).toBeNull();
  expect(auth.supabase).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it("keeps the existing PKCE storage key and waits for a subscriber before processing a callback", async () => {
  window.history.replaceState(null, "", "/?code=fixture");
  const auth = await import("../src/data/auth");
  await auth.authStartup;
  expect(create).not.toHaveBeenCalled();
  const first = auth.supabase!.auth;
  expect(auth.supabase!.auth).toBe(first);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith({
    url: "https://test-project.example.invalid/auth/v1",
    headers: { apikey: "public-test-key", Authorization: "Bearer public-test-key" },
    storageKey: "sb-test-project-auth-token",
    flowType: "pkce",
  });
});
