import { afterEach, expect, it, vi } from "vitest";
import { createImportRequester, type ImportReceipt, type SaveMovie } from "../src/data/libraryImport";

const rows: SaveMovie[] = [{ media_type: "movie", tmdb_id: 603, status: "watched" }];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("uses the current session when an import batch is retried", async () => {
  vi.useFakeTimers();
  let token = "original";
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { "Retry-After": "3" } }))
    .mockResolvedValueOnce(Response.json({ inserted: 1, skipped: 0, unavailable: [] }));
  vi.stubGlobal("fetch", fetchMock);
  const pending = createImportRequester()<ImportReceipt>("commit", rows, () => token,
    new AbortController().signal, vi.fn());

  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  token = "refreshed";
  await vi.advanceTimersByTimeAsync(3250);
  await expect(pending).resolves.toEqual({ inserted: 1, skipped: 0, unavailable: [] });
  expect(fetchMock.mock.calls.map(([, options]) => new Headers(options?.headers).get("Authorization")))
    .toEqual(["Bearer original", "Bearer refreshed"]);
  expect(fetchMock.mock.calls.map(([, options]) => options?.body))
    .toEqual([JSON.stringify({ rows }), JSON.stringify({ rows })]);
});

it("cancels a queued retry and sends no further write", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "3" } }));
  vi.stubGlobal("fetch", fetchMock);
  const controller = new AbortController();
  const onWait = vi.fn();
  const pending = createImportRequester()("commit", rows, () => "session", controller.signal, onWait);
  const reason = new DOMException("Import closed", "AbortError");
  const rejected = expect(pending).rejects.toBe(reason);

  await vi.advanceTimersByTimeAsync(0);
  expect(onWait).toHaveBeenLastCalledWith(3);
  controller.abort(reason);
  await rejected;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("stops after three rate-limited attempts", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({}, { status: 429, headers: { "Retry-After": "3600" } }));
  vi.stubGlobal("fetch", fetchMock);
  const onWait = vi.fn();
  const pending = createImportRequester()("commit", rows, () => "session",
    new AbortController().signal, onWait);
  const rejected = expect(pending).rejects.toMatchObject({ status: 429 });

  await vi.advanceTimersByTimeAsync(120_500);
  await rejected;
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(onWait.mock.calls).toEqual([[0], [60], [0], [60], [0]]);
});
