// @vitest-environment jsdom
import { expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useAppCaches } from "../src/data/useAppCaches";

it("ignores late cache notifications from a different account", () => {
  const view = renderHook(({ token, viewer }) => useAppCaches(token, viewer, "public"), {
    initialProps: { token: "a", viewer: "a" },
  });
  const original = view.result.current;
  view.rerender({ token: "b", viewer: "b" });
  const current = view.result.current;
  act(() => { original.refreshSocial(); original.refreshPicks(); });
  expect(view.result.current.profile).toBe(current.profile);
  expect(view.result.current.recommendations).toBe(current.recommendations);
});

it("refreshes the same account after token renewal", () => {
  const view = renderHook(({ token }) => useAppCaches(token, "a", "public"), {
    initialProps: { token: "a" },
  });
  const original = view.result.current;
  view.rerender({ token: "renewed-a" });
  const current = view.result.current;
  act(() => { original.refreshSocial(); original.refreshPicks(); });
  expect(view.result.current.profile).not.toBe(current.profile);
  expect(view.result.current.recommendations).not.toBe(current.recommendations);
});
