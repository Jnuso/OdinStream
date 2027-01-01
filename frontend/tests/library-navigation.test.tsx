// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import LibraryPage from "../src/pages/LibraryPage";
import { collection, initialJournal } from "../src/demo/journal";
import { useReviews } from "../src/pages/useTitlePageData";
import { useRoute } from "../src/data/navigation";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../src/data/api", async original => ({
  ...await original<typeof import("../src/data/api")>(), api: read,
}));
vi.mock("../src/AppContext", () => ({ useAppContext: () => ({ caches: { statsVersion: 1 } }) }));
vi.mock("../src/components/TrackingContext", () => ({
  useTracking: () => ({ items: collection(initialJournal()), loading: false, item: () => null, pending: () => false }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  read.mockReset();
  window.history.replaceState(null, "", "/");
});

function Library() {
  const { route } = useRoute();
  return route.name === "library" && <LibraryPage route={route} />;
}

it("filters locally before updating the URL and keeps the current media filter", () => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/#/library/watched");
  render(<Library />);
  const input = screen.getByRole("searchbox", { name: "Search Watched" });
  expect(screen.getByRole("link", { name: "Preview Atlas" })).toBeTruthy();
  fireEvent.change(input, { target: { value: "Ann" } });
  expect(screen.queryByRole("link", { name: "Preview Atlas" })).toBeNull();
  expect(screen.getByRole("link", { name: "Preview The Annex" })).toBeTruthy();
  expect(window.location.hash).not.toContain("q=");
  fireEvent.click(screen.getByRole("button", { name: "TV shows" }));
  fireEvent.change(input, { target: { value: "Annex" } });
  act(() => vi.advanceTimersByTime(200));
  expect(window.location.hash).toContain("type=tv");
  expect(window.location.hash).toContain("q=Annex");
  expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("Annex");
  expect(read).not.toHaveBeenCalled();
});

it("does not apply an unfinished filter when the viewer leaves the collection", () => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/#/library/watched");
  render(<Library />);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Annex" } });
  fireEvent.click(screen.getByRole("link", { name: "Watchlist" }));
  act(() => vi.advanceTimersByTime(300));
  expect(window.location.hash).toBe("#/library/watchlist");
  expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
});

it("discards stale episode data and ignores late responses across a retry", async () => {
  const first = { items: [{ id: "first" }] };
  const last = { items: [{ id: "third" }] };
  let resolveSecond!: (value: typeof first) => void;
  read.mockResolvedValueOnce(first)
    .mockReturnValueOnce(new Promise(resolve => { resolveSecond = resolve; }))
    .mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(last);
  const { result, rerender } = renderHook((path: string) => useReviews(path, "viewer", 1), { initialProps: "/1" });
  await act(async () => {});
  expect(result.current.reviews).toEqual(first);
  rerender("/2");
  expect(result.current.reviews).toBeNull();
  await act(async () => rerender("/3"));
  expect(result.current.reviewError).toBe("Offline");
  await act(async () => result.current.retryReviews());
  expect(result.current.reviewError).toBe("");
  await act(async () => resolveSecond(first));
  expect(result.current.reviews).toEqual(last);
});
