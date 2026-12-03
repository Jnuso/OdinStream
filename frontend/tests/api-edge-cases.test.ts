import { afterEach, expect, it, vi } from "vitest";
import { api, ApiError } from "../src/data/api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([429, 503, 504])("preserves HTTP %i and a valid retry interval", async status => {
  const fetch = vi.fn().mockResolvedValue(Response.json(
    { detail: "Try again later." }, { status, headers: { "Retry-After": "12" } },
  ));
  vi.stubGlobal("fetch", fetch);
  await expect(api("/api/catalog/search")).rejects.toMatchObject({ status, retryAfter: 12, message: "Try again later." });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(["-3", "1.5", "never", "9".repeat(400)])("ignores an unusable Retry-After value", async value => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Unavailable", {
    status: 429, headers: { "Retry-After": value },
  })));
  await expect(api("/api/catalog/search")).rejects.toMatchObject({ status: 429, retryAfter: undefined });
});

it.each([502, 503, 504])("uses a safe message when an HTTP %i gateway returns HTML", async status => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>gateway diagnostics</html>", { status })));
  await expect(api("/api/catalog/search")).rejects.toMatchObject({
    status, code: "server_unavailable", message: "OdinStream couldn’t reach the server. Please try again.",
  });
});

it("reports network failure without revealing the transport error", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("internal diagnostics")));
  await expect(api("/api/catalog/search")).rejects.toMatchObject({
    code: "server_unavailable", message: "OdinStream couldn’t reach the server. Please try again.",
  });
});

it("reports an API deadline as unavailability while the caller's route is still active", async () => {
  const deadline = new AbortController();
  const route = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  vi.stubGlobal("fetch", vi.fn((_url: string, { signal }: RequestInit) => new Promise<Response>((_resolve, reject) => {
    signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
  })));

  const result = api("/api/catalog/search", undefined, { signal: route.signal });
  const failure = expect(result).rejects.toMatchObject({ code: "server_unavailable" });
  deadline.abort(new DOMException("API deadline exceeded", "TimeoutError"));

  await failure;
  expect(timeout).toHaveBeenCalledWith(90_000);
  expect(route.signal.aborted).toBe(false);
});

it("handles a successful empty DELETE response without trying to parse JSON", async () => {
  const response = new Response(null, { status: 204 });
  const parse = vi.spyOn(response, "json");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  await expect(api("/api/me/saved-titles/fixture", "fixture-token", { method: "DELETE" })).resolves.toBeUndefined();
  expect(parse).not.toHaveBeenCalled();
});

it("preserves caller cancellation even if a response arrived just before the abort", async () => {
  const controller = new AbortController();
  const reason = new DOMException("Route changed", "AbortError");
  vi.stubGlobal("fetch", vi.fn(async () => {
    controller.abort(reason);
    return Response.json({ items: ["stale result"] });
  }));
  await expect(api("/api/catalog/search", undefined, { signal: controller.signal })).rejects.toBe(reason);
});

it("does not treat a successful response with an invalid JSON body as valid data", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{invalid", { status: 200 })));
  await expect(api("/api/catalog/search")).rejects.toBeInstanceOf(ApiError);
});

it.each([200, 503])("preserves route cancellation during HTTP %i body parsing", async status => {
  const route = new AbortController();
  const reason = new DOMException("Route changed during response body", "AbortError");
  const parsing = Promise.withResolvers<void>();
  const body = Promise.withResolvers<{ message: string }>();
  const response = new Response(null, { status });
  vi.spyOn(response, "json").mockImplementation(() => {
    parsing.resolve();
    return body.promise;
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

  const request = api("/api/catalog/search", undefined, { signal: route.signal });
  const canceled = expect(request).rejects.toBe(reason);
  await parsing.promise;
  route.abort(reason);
  body.resolve({ message: "Response for the previous route" });

  await canceled;
});
