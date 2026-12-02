import { useEffect, useState } from "react";
import { api } from "../data/api";
import Skeleton from "./Skeleton";

type CatalogStats = { minutes: number; runtime_titles: number; genre_titles: number; genres: { name: string; count: number }[] };
type StatsPage = {
  titles: number;
  movies: number;
  shows: number;
  ratings: { stars: number; count: number }[];
  catalog: CatalogStats;
  next_offset: number | null;
};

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

export default function ViewingStats({ token, onLibrary }: { token: string; onLibrary: () => void }) {
  const [pages, setPages] = useState<Record<number, StatsPage>>({});
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void api<StatsPage>(`/api/me/stats?offset=${offset}`, token, { signal: controller.signal }).then(page => {
      if (controller.signal.aborted) return;
      setPages(previous => ({ ...previous, [offset]: page }));
    }).catch(err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Couldn’t load your viewing stats.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, offset, attempt]);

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
    {error && <div role="alert"><p className="form-error">{error}</p>
      <button type="button" className="secondary" onClick={() => { setLoading(true); setError(""); setAttempt(value => value + 1); }}>Try again</button>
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
          {topGenres.length ? <ol className="stats-counts">{topGenres.map(({ name, count }) => <li key={name}><span>{name}</span><strong>{count}</strong></li>)}</ol>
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
