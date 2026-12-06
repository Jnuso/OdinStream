import { api, ApiError } from "./api";
import { savedRegion } from "./region";
import type { CreditRole } from "./routes";
import type { MediaType } from "./social";

// Only public catalog metadata belongs here. Account-owned state is always fetched fresh.
const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 200;
const cache = new Map<string, { expires: number; promise: Promise<unknown> }>();
const inFlight = new Set<Promise<unknown>>();
const preloadedImages = new Map<string, HTMLImageElement>();
let pausePrefetchUntil = 0;

export function titleDetailsPath(mediaType: MediaType, id: number) {
  const region = savedRegion();
  return `/api/catalog/${mediaType}/${id}${region === "US" ? "" : `?region=${region}`}`;
}

export function creditsPath(id: number, role: CreditRole) {
  return `/api/catalog/people/${id}/credits${role === "acting" ? "" : `?role=${role}`}`;
}

export function seasonPath(id: number, season: number) {
  return `/api/catalog/tv/${id}/seasons/${season}`;
}

export function catalogImageUrl(path: string, size: "w185" | "w342" | "w780" | "h632") {
  return `https://image.tmdb.org/t/p/${size}${path}`;
}

export function cachedCatalog<T>(path: string, speculative = false): Promise<T> {
  if (!path.startsWith("/api/catalog/")) throw new Error("Only public catalog paths can be cached.");
  const existing = cache.get(path);
  if (existing && existing.expires > Date.now()) {
    cache.delete(path);
    cache.set(path, existing);
    return existing.promise as Promise<T>;
  }
  cache.delete(path);
  const entry = { expires: Infinity, promise: Promise.resolve() as Promise<unknown> };
  const request = speculative ? api<T>(path, undefined, { priority: "low" }) : api<T>(path);
  entry.promise = request.then(data => {
    entry.expires = Date.now() + TTL_MS;
    return data;
  }, error => {
    if (cache.get(path) === entry) cache.delete(path);
    if (error instanceof ApiError && (error.status === 429 || error.code === "catalog_rate_limited")) {
      pausePrefetchUntil = Math.max(pausePrefetchUntil, Date.now() + (error.retryAfter ?? 60) * 1000);
    }
    throw error;
  }).finally(() => {
    inFlight.delete(request);
  });
  inFlight.add(request);
  cache.set(path, entry);
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  return entry.promise as Promise<T>;
}

export function canPrefetchCatalog() {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  return !document.hidden && navigator.onLine && !connection?.saveData &&
    connection?.effectiveType !== "slow-2g" && connection?.effectiveType !== "2g";
}

// Start one likely destination after visible catalog work settles. Never queue a backlog of predictions.
export function scheduleCatalogPrefetch(paths: readonly string[], {
  delay = 0, image,
}: { delay?: number; image?: "poster_path" | "profile_path" } = {}) {
  let timer: number;
  let checks = 0;
  let active = true;
  function start() {
    if (!canPrefetchCatalog() || Date.now() < pausePrefetchUntil) return;
    if (inFlight.size) {
      if (++checks < 5) timer = window.setTimeout(start, 80);
      return;
    }
    paths.forEach((path, index) => {
      void cachedCatalog<Partial<Record<"poster_path" | "profile_path", string | null>>>(path, true).then(data => {
        if (!active || !image || index !== 0 || !canPrefetchCatalog()) return;
        const imagePath = data[image];
        if (!imagePath || !/^\/[a-zA-Z0-9._-]+$/.test(imagePath)) return;
        const url = catalogImageUrl(imagePath, "w342");
        if (preloadedImages.has(url)) return;
        const preload = new Image();
        preload.fetchPriority = "low";
        preload.onerror = () => { if (preloadedImages.get(url) === preload) preloadedImages.delete(url); };
        preloadedImages.set(url, preload);
        if (preloadedImages.size > 12) preloadedImages.delete(preloadedImages.keys().next().value!);
        preload.src = url;
      }).catch(() => {});
    });
  }
  timer = window.setTimeout(start, delay);
  return () => { active = false; window.clearTimeout(timer); };
}

export function prefetchTitle(mediaType: MediaType, id: number, delay?: number) {
  return scheduleCatalogPrefetch([titleDetailsPath(mediaType, id)], { delay, image: "poster_path" });
}

export function prefetchPerson(id: number, role: CreditRole, delay?: number) {
  return scheduleCatalogPrefetch([`/api/catalog/people/${id}`, creditsPath(id, role)], { delay, image: "profile_path" });
}

export function clearCatalogCache() {
  cache.clear();
  inFlight.clear();
  preloadedImages.clear();
  pausePrefetchUntil = 0;
}
