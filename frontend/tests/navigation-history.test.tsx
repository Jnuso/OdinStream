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
  act(() => { document.documentElement.scrollTop = 400; fireEvent.scroll(window); });
  act(() => navigateRoute({ name: "title", mediaType: "movie", id: 603 }));
  act(() => { document.documentElement.scrollTop = 180; fireEvent.scroll(window); });
  act(() => {
    history.replaceState(null, "", "#/library");
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() => expect(document.documentElement.scrollTop).toBe(400));
  act(() => {
    history.replaceState(null, "", "#/title/movie/603");
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() => expect(document.documentElement.scrollTop).toBe(180));
});
