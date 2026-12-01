const base = (import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? "http://127.0.0.1:8000" : "")).replace(/\/$/, "");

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
  const headers = new Headers(options.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.body) headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch(apiUrl(path), { ...options, headers });
  } catch {
    throw new Error("Could not reach the API. Make sure the backend is running.");
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const retryAfter = response.headers.get("Retry-After");
    const message = data?.message || (typeof data?.detail === "string" ? data.detail : "The request failed. Please try again.");
    throw new ApiError(message, data?.error,
      response.status, retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined);
  }
  return response.status === 204 ? (undefined as T) : response.json() as Promise<T>;
}
