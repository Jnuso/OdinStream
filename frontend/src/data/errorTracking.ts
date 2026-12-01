import type { ErrorEvent, StackFrame } from "@sentry/browser";

type Source = "react" | "browser" | "api-network" | "api-server";
const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
export const errorTrackingEnabled = Boolean(dsn);
const exceptionTypes = new Set(["Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "URIError"]);
const lastAvailabilityReport = new Map<Source, number>();
let sdk: Promise<typeof import("@sentry/browser") | null> | undefined;

function scrubFrame(frame: StackFrame): StackFrame | undefined {
  if (!frame.filename) return;
  try {
    const url = new URL(frame.filename, window.location.origin);
    if (url.origin !== window.location.origin || !/^\/(assets|src)\/[a-z0-9/_.-]+\.(js|tsx?)$/i.test(url.pathname)) return;
    return { filename: url.pathname, lineno: frame.lineno, colno: frame.colno, in_app: true };
  } catch {
    return undefined;
  }
}

export function scrubBrowserError(event: ErrorEvent): ErrorEvent | null {
  if (!event.exception?.values?.length) return null;
  const rawSource = event.tags?.source;
  const source = rawSource === "react" || rawSource === "api-network" || rawSource === "api-server" ? rawSource : "browser";
  return {
    type: undefined,
    event_id: event.event_id, timestamp: event.timestamp, platform: event.platform, level: event.level,
    release: event.release, environment: event.environment, tags: { source },
    fingerprint: source.startsWith("api-") ? [source] : undefined,
    exception: { values: event.exception.values.map(item => ({
      type: item.type && exceptionTypes.has(item.type) ? item.type : "Error",
      value: { react: "React render failure", browser: "Browser runtime failure", "api-network": "API connection failed",
        "api-server": "API returned a server error" }[source],
      stacktrace: { frames: item.stacktrace?.frames?.flatMap(frame => {
        const clean = scrubFrame(frame);
        return clean ? [clean] : [];
      }) ?? [] },
    })) },
  };
}

export function startErrorTracking() {
  if (!dsn) return;
  sdk ??= import("@sentry/browser").then(monitor => {
    monitor.init({
      dsn,
      environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
      release: import.meta.env.VITE_SENTRY_RELEASE || undefined,
      defaultIntegrations: false,
      integrations: [monitor.globalHandlersIntegration()],
      dataCollection: { userInfo: false, httpBodies: [], frameContextLines: 0 },
      sendClientReports: false,
      beforeSend: scrubBrowserError,
    });
    return monitor;
  }).catch(() => null);
  return sdk;
}

export function reportBrowserError(error: unknown, source: Source) {
  if (!errorTrackingEnabled) return;
  void startErrorTracking()?.then(monitor => monitor?.captureException(error, { tags: { source } })).catch(() => {});
}

export function reportAvailabilityFailure(source: "api-network" | "api-server") {
  if (!errorTrackingEnabled) return;
  const now = performance.now();
  const last = lastAvailabilityReport.get(source);
  if (last !== undefined && now - last < 60_000) return;
  lastAvailabilityReport.set(source, now);
  reportBrowserError(new Error("API availability failure"), source);
}
