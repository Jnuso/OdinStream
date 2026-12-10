// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cachedCatalog, clearCatalogCache, scheduleCatalogPrefetch } from "../src/data/catalogCache";

afterEach(() => { clearCatalogCache(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("shares in-flight public metadata requests and expires successful responses after five minutes", async () => {
  let now = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ name: "A show" })));
  vi.stubGlobal("fetch", fetchMock);
  const path = "/api/catalog/tv/42";
  const first = cachedCatalog(path);
  const second = cachedCatalog(path);
  await Promise.all([first, second]);
  expect(fetchMock).toHaveBeenCalledOnce();
  now += 299999;
  await cachedCatalog(path);
  expect(fetchMock).toHaveBeenCalledOnce();
  now += 1;
  await cachedCatalog(path);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  { response: () => Response.json({ message: "Unavailable" }, { status: 503 }), message: "Unavailable" },
  { response: () => new Response("<html>Proxy fallback</html>"), message: "OdinStream couldn’t reach the server" },
])("evicts a failed catalog response and retries on the next request ($message)", async ({ response, message }) => {
  const fetchMock = vi.fn().mockResolvedValueOnce(response())
    .mockResolvedValueOnce(new Response(JSON.stringify({ name: "A show" })));
  vi.stubGlobal("fetch", fetchMock);
  await expect(cachedCatalog("/api/catalog/tv/42")).rejects.toThrow(message);
  await expect(cachedCatalog("/api/catalog/tv/42")).resolves.toEqual({ name: "A show" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("rejects account-owned paths without making a request", () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  expect(() => cachedCatalog("/api/me/saved-titles")).toThrow("Only public catalog paths");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("waits for the visible catalog request and shares the prediction with the next click", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let finish!: (response: Response) => void;
  const fetchMock = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
    .mockImplementation(() => Promise.resolve(Response.json({ name: "The next show" })));
  vi.stubGlobal("fetch", fetchMock);

  const home = cachedCatalog("/api/catalog/trending");
  const nextTitle = "/api/catalog/tv/42";
  scheduleCatalogPrefetch([nextTitle]);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock).toHaveBeenCalledOnce();
  finish(Response.json({ items: [] }));
  await home;
  await vi.advanceTimersByTimeAsync(80);
  await expect(cachedCatalog(nextTitle)).resolves.toEqual({ name: "The next show" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][1]).toMatchObject({ priority: "low" });
});

it("pauses predictions after a rate limit and allows a foreground request", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "5" } }))
    .mockImplementation(() => Promise.resolve(Response.json({ items: [] })));
  vi.stubGlobal("fetch", fetchMock);
  await expect(cachedCatalog("/api/catalog/trending")).rejects.toMatchObject({ status: 429 });
  scheduleCatalogPrefetch(["/api/catalog/tv/42"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock).toHaveBeenCalledOnce();
  await cachedCatalog("/api/catalog/tv/43");
  await vi.advanceTimersByTimeAsync(5000);
  scheduleCatalogPrefetch(["/api/catalog/tv/42"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
