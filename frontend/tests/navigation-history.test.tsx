// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { navigateRoute, useRoute } from "../src/data/navigation";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); document.documentElement.scrollTop = 0; history.replaceState(null, "", "/"); });

it("restores again after a loading layout shrinks and respects keyboard scrolling", async () => {
  let resize!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() { disconnect(); }
  });
  history.replaceState(null, "", "#/library");
  sessionStorage.setItem("odin:scroll:#/library", "400");
  renderHook(() => useRoute());
  act(() => navigateRoute({ name: "title", mediaType: "movie", id: 603 }));
  sessionStorage.setItem("odin:scroll:#/library", "400");
  act(() => {
    history.replaceState(null, "", "#/library");
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() => expect(document.documentElement.scrollTop).toBe(400));
  expect(disconnect).not.toHaveBeenCalled();
  // The browser clamps scrollTop while the destination shows a short skeleton.
  document.documentElement.scrollTop = 0;
  act(() => resize());
  expect(document.documentElement.scrollTop).toBe(400);
  fireEvent.keyDown(window, { key: "PageDown" });
  expect(disconnect).toHaveBeenCalledTimes(1);
  document.documentElement.scrollTop = 600;
  act(() => resize());
  expect(document.documentElement.scrollTop).toBe(600);
});

it("restores both pages after back and forward navigation", async () => {
  history.replaceState(null, "", "#/library");
  renderHook(() => useRoute());
  const libraryState = history.state;
  act(() => { document.documentElement.scrollTop = 400; fireEvent.scroll(window); });
  act(() => navigateRoute({ name: "title", mediaType: "movie", id: 603 }));
  const titleState = history.state;
  act(() => { document.documentElement.scrollTop = 180; fireEvent.scroll(window); });
  act(() => {
    history.replaceState(libraryState, "", "#/library");
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() => expect(document.documentElement.scrollTop).toBe(400));
  act(() => {
    history.replaceState(titleState, "", "#/title/movie/603");
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() => expect(document.documentElement.scrollTop).toBe(180));
});

it("keeps separate positions for repeated visits to the same route", async () => {
  history.replaceState({ marker: "preserved" }, "", "#/library");
  renderHook(() => useRoute());
  const firstLibrary = history.state;
  expect(firstLibrary.marker).toBe("preserved");
  document.documentElement.scrollTop = 400;
  act(() => navigateRoute({ name: "title", mediaType: "movie", id: 603 }));
  const title = history.state;
  document.documentElement.scrollTop = 180;
  act(() => navigateRoute({ name: "library" }));
  const secondLibrary = history.state;
  expect(secondLibrary.odinScrollId).not.toBe(firstLibrary.odinScrollId);
  document.documentElement.scrollTop = 900;
  act(() => navigateRoute({ name: "home" }));
  for (const [hash, state, top] of [
    ["#/library", secondLibrary, 900],
    ["#/title/movie/603", title, 180],
    ["#/library", firstLibrary, 400],
  ] as const) {
    act(() => {
      history.replaceState(state, "", hash);
      window.dispatchEvent(new PopStateEvent("popstate"));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(document.documentElement.scrollTop).toBe(top));
  }
});
