import { reportAvailabilityFailure } from "./errorTracking";
import { DEMO_TOKEN, isDemo } from "./demoMode";

const base = (import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? "http://127.0.0.1:8000" : "")).replace(/\/$/, "");
const REQUEST_TIMEOUT_MS = 90_000;
const unavailable = "OdinStream couldn’t reach the server. Please try again.";

export function apiUrl(path: string) {
  return `${base}${path}`;
}

export class ApiError extends Error {
  readonly code?: string;
  readonly status?: number;
  readonly retryAfter?: number;

  constructor(message: string, code?: string, status?: number, retryAfter?: number) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export async function api<T>(path: string, token?: string, options: RequestInit = {}): Promise<T> {
  if (isDemo || token === DEMO_TOKEN) {
    if (!isDemo || (token && token !== DEMO_TOKEN)) throw new ApiError("This session is unavailable.");
    const { demoRequest } = await import("../demo/api");
    options.signal?.throwIfAborted();
    return demoRequest(path, options) as T;
  }
  const headers = new Headers(options.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.body) headers.set("Content-Type", "application/json");
  let response: Response;
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    response = await fetch(apiUrl(path), { ...options, headers, signal });
    options.signal?.throwIfAborted();
  } catch (error) {
    if (options.signal?.aborted) throw error;
    reportAvailabilityFailure("api-network");
    throw new ApiError(unavailable, "server_unavailable");
  }
  if (!response.ok) {
    const data = await response.json().catch(error => {
      if (options.signal?.aborted) throw error;
      return null;
    });
    options.signal?.throwIfAborted();
    if (response.status >= 500) reportAvailabilityFailure("api-server");
    const retryAfter = response.headers.get("Retry-After");
    const retrySeconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : NaN;
    const gatewayFailure = [502, 503, 504].includes(response.status);
    const fallback = gatewayFailure ? unavailable : "The request failed. Please try again.";
    const message = typeof data?.message === "string" && data.message.trim() ? data.message
      : typeof data?.detail === "string" && data.detail.trim() ? data.detail : fallback;
    const code = typeof data?.error === "string" && data.error.trim() ? data.error
      : gatewayFailure ? "server_unavailable" : undefined;
    throw new ApiError(message, code,
      response.status, Number.isSafeInteger(retrySeconds) ? retrySeconds : undefined);
  }
  if (response.status === 204) return undefined as T;
  try {
    const data = await response.json() as T;
    options.signal?.throwIfAborted();
    return data;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    reportAvailabilityFailure("api-server");
    throw new ApiError(unavailable, "server_unavailable", response.status);
  }
}
