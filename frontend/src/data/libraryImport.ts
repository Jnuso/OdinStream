import { api, ApiError } from "./api";
import type { MovieStatus, SourceMovie } from "./letterboxd";
import type { TraktTvRow } from "./trakt";

export const IMPORT_BATCH_SIZE = 25;
export type MatchMovie = { name: string; year: number; status: MovieStatus };
export type Candidate = {
  tmdb_id: number; name: string; year: number | null;
  poster_path?: string | null; overview?: string | null; release_date?: string | null;
};
export type MovieMatch = { state: "matched" | "review" | "not_found"; candidates: Candidate[] };
export type SaveMovie = { media_type: "movie"; tmdb_id: number; status: MovieStatus };
export type ImportReceipt = { inserted: number; skipped: number; unavailable: number[] };

export function matchQuery(movie: SourceMovie): MatchMovie | null {
  const year = Number(movie.year);
  if (!movie.name || [...movie.name].length > 200 || !/^\d{4}$/.test(movie.year) || year < 1870 || year > 2100) return null;
  return { name: movie.name, year, status: movie.status };
}

function delay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function createImportRequester() {
  let nextRequestAt = 0;

  return async function request<T>(path: "match" | "commit" | "tv", rows: MatchMovie[] | SaveMovie[] | TraktTvRow[], token: () => string,
                                   signal: AbortSignal, onWait: (seconds: number) => void): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await delay(nextRequestAt - Date.now(), signal);
      onWait(0);
      // The two import routes share a rolling 30 requests/minute budget.
      nextRequestAt = Date.now() + 2100;
      try {
        return await api<T>(`/api/me/import/${path}`, token(), { method: "POST", body: JSON.stringify({ rows }), signal });
      } catch (error) {
        if (signal.aborted || !(error instanceof ApiError) || error.status !== 429) throw error;
        const seconds = Math.max(1, Math.min(error.retryAfter ?? 60, 60));
        nextRequestAt = Math.max(nextRequestAt, Date.now() + seconds * 1000 + 250);
        if (attempt >= 2) throw error;
        onWait(seconds);
      }
    }
  };
}
