// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { act, cleanup, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { navigateRoute, useRoute } from "../src/data/navigation";

afterEach(() => { cleanup(); sessionStorage.clear(); document.documentElement.scrollTop = 0; history.replaceState(null, "", "/"); });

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
