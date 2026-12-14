import { useEffect, useState } from "react";
import { ApiError } from "../data/api";
import type { createPageCache } from "../data/pageCache";
import { fetchViewingStats, type CatalogStats, type StatsPage } from "../data/viewingStats";
import Skeleton from "./Skeleton";

function mergeCatalog(first: CatalogStats, extra: CatalogStats): CatalogStats {
  const totals = new Map(first.genres.map(({ name, count }) => [name, count]));
  for (const { name, count } of extra.genres) totals.set(name, (totals.get(name) ?? 0) + count);
  return {
    minutes: first.minutes + extra.minutes,
    runtime_titles: first.runtime_titles + extra.runtime_titles,
    genre_titles: first.genre_titles + extra.genre_titles,
    genres: Array.from(totals, ([name, count]) => ({ name, count })),
  };
}

function formatTime(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

export default function ViewingStats({ token, cache, onLibrary }: {
  token: string; cache?: ReturnType<typeof createPageCache<StatsPage>>; onLibrary: () => void;
}) {
  const [pages, setPages] = useState<Record<number, StatsPage>>({});
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; reload: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const request = offset === 0 && cache ? cache.load() : fetchViewingStats(token, offset, controller.signal);
    void request.then(page => {
      if (controller.signal.aborted) return;
      setPages(previous => ({ ...previous, [offset]: page }));
    }).catch(err => {
      if (!controller.signal.aborted) setError({
        message: err instanceof Error ? err.message : "Couldn’t load your viewing stats.",
        reload: err instanceof ApiError && err.code === "stats_page_not_found" && offset > 0,
      });
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, cache, offset, attempt]);

  const first = pages[0];
  const nextOffset = (pages[offset] ?? first)?.next_offset ?? null;
  const catalog = first && Object.entries(pages).reduce((total, [pageOffset, page]) =>
    pageOffset === "0" ? total : mergeCatalog(total, page.catalog), first.catalog);
  const topGenres = [...(catalog?.genres ?? [])].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5);
  const ratings = first?.ratings ?? [];
  const ratingCount = ratings.reduce((total, rating) => total + rating.count, 0);

  return <section className="viewing-stats">
    <div className="page-heading">
      <div><h1>Viewing stats</h1><p>Based on watched movies, completed shows, and episodes you marked watched.</p></div>
      <button type="button" className="secondary" onClick={onLibrary}>Back to library</button>
    </div>
    {error && <div role="alert"><p className="form-error">{error.message}</p>
      <button type="button" className="secondary" onClick={() => {
        setLoading(true);
        setError(null);
        if (error.reload) {
          cache?.invalidate();
          setPages({});
          setOffset(0);
        } else {
          setAttempt(value => value + 1);
        }
      }}>{error.reload ? "Reload stats" : "Try again"}</button>
    </div>}
    {loading && !first && <Skeleton label="Loading viewing stats…" variant="rows" waking />}
    {first && catalog && <>
      {nextOffset !== null && <p className="muted">Viewing time and top genres reflect the titles loaded so far. Include older titles for a fuller picture.</p>}
      <div className="stats-panels">
        <section><h2>Titles watched</h2><strong className="stats-value">{first.titles}</strong>
          <p className="muted">{first.movies} {first.movies === 1 ? "movie" : "movies"} · {first.shows} {first.shows === 1 ? "show" : "shows"}</p></section>
        <section><h2>Estimated viewing time</h2><strong className="stats-value">{catalog.runtime_titles ? formatTime(catalog.minutes) : "—"}</strong>
          <p className="muted">Runtime available for {catalog.runtime_titles} of {first.titles} titles.</p></section>
        <section><h2>Top genres</h2>
          {topGenres.length ? <ol className="stats-counts">{topGenres.map(({ name, count }) => <li key={name}><span>{name}</span>
            <span className="stats-bar" aria-hidden="true"><span style={{ width: `${count / Math.max(1, topGenres[0].count) * 100}%` }} /></span>
            <strong>{count}</strong></li>)}</ol>
            : <p className="muted">No genres available yet.</p>}
          {!!topGenres.length && <p className="muted">Genre data available for {catalog.genre_titles} of {first.titles} titles.</p>}
        </section>
        <section><h2>Your ratings</h2>
          {ratingCount ? <ul className="stats-counts">{Array.from({ length: 10 }, (_, index) => (index + 1) / 2).map(stars => {
            const count = ratings.find(rating => rating.stars === stars)?.count ?? 0;
            return <li key={stars}><span>{stars} {stars === 1 ? "star" : "stars"}</span>
              <span className="stats-bar" aria-hidden="true"><span style={{ width: `${count / ratingCount * 100}%` }} /></span>
              <strong>{count}</strong></li>;
          })}</ul> : <p className="muted">Ratings you post will appear here.</p>}
        </section>
      </div>
      {!error && nextOffset !== null && <button type="button" className="secondary" disabled={loading}
        onClick={() => { setLoading(true); setOffset(nextOffset); }}>
        {loading ? "Loading older titles…" : "Include older titles"}
      </button>}
    </>}
  </section>;
}
