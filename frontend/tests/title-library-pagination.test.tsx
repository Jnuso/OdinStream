// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLibraryEntry, type Details } from "../src/pages/useTitlePageData";

const title: Details = { id: 603, media_type: "movie", name: "The Matrix", poster_path: null,
  release_date: null, overview: "", genres: [], seasons: [], runtime: null,
  availability: { link: null, flatrate: [], rent: [], buy: [] } };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([0, 50, -1, 50.5, Number.MAX_SAFE_INTEGER + 1])("stops a library lookup with invalid next offset %s and can retry", async next => {
  let recovered = false;
  const request = vi.fn((_input: RequestInfo | URL) => {
    if (recovered) return Promise.resolve(Response.json({ items: [{ id: "saved", media_type: "movie", tmdb_id: 603, status: "watched" }], next_offset: null }));
    if (request.mock.calls.length > 2) return new Promise<Response>(() => {});
    return Promise.resolve(Response.json({ items: [], next_offset: request.mock.calls.length === 1 ? 50 : next }));
  });
  vi.stubGlobal("fetch", request);
  const view = renderHook(() => useLibraryEntry(title, "token"));
  await waitFor(() => expect(view.result.current.currentLibraryCheck?.error).toBe("Could not check your library."));
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => view.result.current.saveStatus("watchlist"));
  expect(request).toHaveBeenCalledTimes(2);
  recovered = true;
  act(() => view.result.current.retryLibrary());
  await waitFor(() => expect(view.result.current.savedEntry?.status).toBe("watched"));
  expect(view.result.current.currentLibraryCheck?.error).toBeUndefined();
});
