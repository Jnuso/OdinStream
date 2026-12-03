// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { api } from "../src/data/api";
import { scrubBrowserError } from "../src/data/errorTracking";

it("keeps safe first-party stack locations and strips event details", () => {
  const origin = window.location.origin;
  const report = scrubBrowserError({
    type: undefined,
    event_id: "fixture",
    user: { email: "fixture@example.test" },
    request: { url: `${origin}/?code=private-auth-code`, headers: { Authorization: "private-token" } },
    breadcrumbs: [{ message: "private-breadcrumb" }],
    extra: { value: "private-detail" },
    tags: { source: "react", user: "private-id" },
    exception: { values: [{ type: "TypeError", value: "private-exception", stacktrace: { frames: [
      { filename: `${origin}/assets/index-Qm9.js?code=private-auth-code`, lineno: 14, colno: 5, function: "private-function" },
      { filename: "https://example.test/assets/library.js", lineno: 2 },
    ] } }] },
  });

  expect(report?.tags).toEqual({ source: "react" });
  expect(report?.exception?.values).toEqual([{ type: "TypeError", value: "React render failure",
    stacktrace: { frames: [{ filename: "/assets/index-Qm9.js", lineno: 14, colno: 5, in_app: true }] } }]);
  expect(JSON.stringify(report)).not.toMatch(/private-|fixture@example|Authorization/);
});

it("groups availability failures without relying on response data", () => {
  const report = scrubBrowserError({ type: undefined, tags: { source: "api-server" },
    exception: { values: [{ value: "private body text" }] } });
  expect(report?.fingerprint).toEqual(["api-server"]);
  expect(report?.exception?.values?.[0].value).toBe("API returned a server error");
  expect(scrubBrowserError({ type: undefined, message: "unstructured data" })).toBeNull();
});

it("treats an HTML response from the API as a retryable availability failure", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Proxy fallback</html>", {
    headers: { "Content-Type": "text/html" },
  })));
  try {
    await expect(api("/api/catalog/trending")).rejects.toMatchObject({
      code: "server_unavailable",
      message: "OdinStream couldn’t reach the server. Please try again.",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("uses the retry message when a gateway error has a non-text message", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(
    { message: { internal: "proxy details" }, error: ["invalid"] },
    { status: 503, headers: { "Retry-After": "30" } },
  )));
  try {
    await expect(api("/api/catalog/trending")).rejects.toMatchObject({
      code: "server_unavailable", status: 503, retryAfter: 30,
      message: "OdinStream couldn’t reach the server. Please try again.",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("preserves caller cancellation while reading a gateway error response", async () => {
  const controller = new AbortController();
  const reason = new DOMException("View closed", "AbortError");
  const response = Response.json({}, { status: 503 });
  vi.spyOn(response, "json").mockImplementation(async () => {
    controller.abort(reason);
    throw reason;
  });
  vi.stubGlobal("fetch", vi.fn(async () => response));
  try {
    await expect(api("/api/catalog/trending", undefined, { signal: controller.signal })).rejects.toBe(reason);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([false, true])("limits availability reports per source and permits recovery (first submission throws: %s)", async firstSubmissionThrows => {
  let elapsed = 0;
  vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  const captureException = vi.fn();
  if (firstSubmissionThrows) {
    captureException.mockImplementationOnce(() => { throw new Error("Telemetry transport unavailable"); });
  }
  vi.doMock("@sentry/browser", () => ({
    init: vi.fn(), globalHandlersIntegration: vi.fn(), captureException,
  }));
  vi.stubEnv("VITE_SENTRY_DSN", "https://fixture@example.invalid/1");
  vi.resetModules();
  try {
    const { reportAvailabilityFailure, startErrorTracking } = await import("../src/data/errorTracking");
    await startErrorTracking();
    reportAvailabilityFailure("api-server");
    reportAvailabilityFailure("api-server");
    reportAvailabilityFailure("api-network");
    elapsed = 59_999;
    reportAvailabilityFailure("api-server");
    elapsed = 60_000;
    reportAvailabilityFailure("api-server");
    await Promise.resolve();
    expect(captureException.mock.calls.map(([, context]) => context.tags.source))
      .toEqual(["api-server", "api-network", "api-server"]);
    expect(captureException.mock.results.slice(1).map(result => result.type)).toEqual(["return", "return"]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.doUnmock("@sentry/browser");
    vi.resetModules();
  }
});

it("preserves API failure and recovery when the telemetry SDK cannot initialize", async () => {
  const init = vi.fn(() => { throw new Error("Telemetry configuration rejected"); });
  const captureException = vi.fn();
  vi.doMock("@sentry/browser", () => ({ init, globalHandlersIntegration: vi.fn(), captureException }));
  vi.stubEnv("VITE_SENTRY_DSN", "https://fixture@example.invalid/1");
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ message: "Try again later." }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [] })));
  vi.resetModules();
  try {
    const { api: configuredApi } = await import("../src/data/api");
    const { startErrorTracking } = await import("../src/data/errorTracking");

    await expect(configuredApi("/api/catalog/trending")).rejects.toMatchObject({
      status: 503, code: "server_unavailable", message: "Try again later.",
    });
    await expect(startErrorTracking()).resolves.toBeNull();
    await expect(configuredApi("/api/catalog/trending")).resolves.toEqual({ items: [] });
    expect(init).toHaveBeenCalledOnce();
    expect(captureException).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.doUnmock("@sentry/browser");
    vi.resetModules();
  }
});
