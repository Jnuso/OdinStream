// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useAppCaches } from "../src/data/useAppCaches";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("ignores late cache notifications from a different account", () => {
  const view = renderHook(({ token, viewer }) => useAppCaches(token, viewer, "public"), {
    initialProps: { token: "a", viewer: "a" },
  });
  const original = view.result.current;
  view.rerender({ token: "b", viewer: "b" });
  const current = view.result.current;
  act(() => { original.refreshSocial(); original.refreshPicks(); original.refreshLibrary(); original.refreshProgress(); original.refreshFavorites(); original.refreshReviews(); });
  expect(view.result.current.profile).toBe(current.profile);
  expect(view.result.current.libraryVersion).toBe(current.libraryVersion);
  expect(view.result.current.progressVersion).toBe(current.progressVersion);
  expect(view.result.current.favoriteVersion).toBe(current.favoriteVersion);
  expect(view.result.current.recommendations).toBe(current.recommendations);
  expect(view.result.current.stats).toBe(current.stats);
});

it("refreshes the active stats cache when an old-token review write completes", async () => {
  let ratings = 2;
  const request = vi.fn(async () => Response.json({ ratings }));
  vi.stubGlobal("fetch", request);
  const view = renderHook(({ token }) => useAppCaches(token, "a", "public"), { initialProps: { token: "a" } });
  const original = view.result.current;
  view.rerender({ token: "renewed-a" });
  await view.result.current.stats.load();
  ratings = 1;
  act(() => original.refreshReviews());
  expect(await view.result.current.stats.load()).toEqual({ ratings: 1 });
  expect(request).toHaveBeenCalledTimes(2);
});

it("refreshes the same account after token renewal", () => {
  const view = renderHook(({ token }) => useAppCaches(token, "a", "public"), {
    initialProps: { token: "a" },
  });
  const original = view.result.current;
  view.rerender({ token: "renewed-a" });
  const current = view.result.current;
  act(() => { original.refreshSocial(); original.refreshPicks(); original.refreshLibrary(); original.refreshProgress(); original.refreshFavorites(); });
  expect(view.result.current.profile).not.toBe(current.profile);
  expect(view.result.current.recommendations).not.toBe(current.recommendations);
});


it("invalidates the active library cache after a token-renewed write", () => {
  const view = renderHook(({ token }) => useAppCaches(token, "a", "public"), {
    initialProps: { token: "a" },
  });
  const original = view.result.current;
  view.rerender({ token: "renewed-a" });
  const invalidate = vi.spyOn(view.result.current.library, "invalidate");
  act(() => original.refreshLibrary());
  expect(invalidate).toHaveBeenCalledOnce();
});
