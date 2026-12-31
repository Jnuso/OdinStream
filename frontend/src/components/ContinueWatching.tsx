import { useEffect, useMemo, useState } from "react";
import { nextEpisode, type NextEpisode } from "../data/episodes";
import { asTitle, episodeLabel, type LibraryItem } from "../data/tracking";
import { Artwork, MoreButton, PreviewLink } from "./MediaCard";
import RouteLink from "./RouteLink";
import Skeleton from "./Skeleton";
import { useTracking } from "./TrackingContext";

type Candidate = { item: LibraryItem; next?: NextEpisode; failed?: boolean };

function EpisodeCard({ item, next, failed }: Candidate) {
  const tracking = useTracking();
  const show = next?.show ?? asTitle(item);
  const seasonSize = next?.show.seasons.find(season => season.season_number === next.season_number)?.episode_count;
  return <article className="next-card" aria-label={show.name}>
    <PreviewLink className="next-link" title={show}>
      <Artwork src={next?.still_path || show.backdrop_path || show.poster_path} name={show.name} priority />
      <div>
        <strong>{show.name}</strong>
        <small>{next ? [next.earlier && "Earlier episode", episodeLabel(next.season_number, next.episode_number), next.name].filter(Boolean).join("  ·  ")
          : failed ? "Next episode unavailable" : "Choose an episode"}</small>
      </div>
    </PreviewLink>
    {next ? <button className="link-action" disabled={tracking.pending(show)}
      aria-label={`Mark watched · ${show.name} · ${episodeLabel(next.season_number, next.episode_number)}`}
      onClick={() => tracking.log(show, next)}>Mark watched</button>
      : <RouteLink className="link-action" to={{ name: "title", mediaType: "tv", id: show.id, section: "progress" }}>View episodes</RouteLink>}
    <MoreButton name={show.name} onClick={() => tracking.more(show)} />
    {next && !!seasonSize && item.season_number === next.season_number &&
      <progress className="season-count" aria-label={`Episodes watched in season ${next.season_number}`}
        value={Math.min(item.season_watched ?? 0, seasonSize)} max={seasonSize} />}
  </article>;
}

export default function ContinueWatching({ full = false }: { full?: boolean }) {
  const tracking = useTracking();
  const [limit, setLimit] = useState(full ? 12 : 3);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ rows: Candidate[]; more: boolean; loading: boolean }>();
  const following = useMemo(() => tracking.items.filter(item => item.media_type === "tv" &&
    (item.status === "watching" || (item.status === "completed" && item.episode_number !== null)))
    .sort((a, b) => Date.parse(b.last_activity || b.updated_at || "") - Date.parse(a.last_activity || a.updated_at || "")),
  [tracking.items]);
  const shows = useMemo(() => following.filter(item => !item.caught_up), [following]);

  useEffect(() => {
    let active = true;
    async function read() {
      const rows: Candidate[] = [];
      let offset = 0;
      // Resolve the most recent shows first. A series caught up to its last
      // released episode is skipped, but can return on the next release.
      // A long import of completed series must not exhaust the catalog request
      // budget before the viewer can open a poster or search. Continue on demand.
      const scan = Math.min(shows.length, limit + 6);
      while (active && offset < scan && rows.length < limit) {
        const batch = shows.slice(offset, Math.min(scan, offset + Math.min(3, limit - rows.length)));
        const resolved = await Promise.all(batch.map(async item => {
          try {
            const next = await nextEpisode(item);
            return next ? { item, next } : null;
          } catch { return { item, failed: true }; }
        }));
        if (!active) return;
        for (const row of resolved) if (row) rows.push(row);
        offset += batch.length;
        if (rows.length && rows.length < limit && offset < scan) setResult({ rows: [...rows], loading: true, more: false });
      }
      if (active) setResult({ rows, more: offset < shows.length, loading: false });
    }
    if (!tracking.loading) void read();
    return () => { active = false; };
  }, [shows, limit, attempt, tracking.loading]);

  const rows = result?.rows.filter(({ item }) => {
    const current = tracking.item(item);
    return current && !current.caught_up && current.status === item.status && current.last_id === item.last_id;
  }) ?? [];

  return <section aria-label="Continue watching" className={full ? "continue-full" : "continue-home"}>
    {!full && <div className="shelf-heading"><h2>Continue watching</h2>
      <RouteLink className="link-action" to={{ name: "library", status: "watching" }}>View all</RouteLink>
    </div>}
    {tracking.error && <p role="alert" className="quiet-state">Couldn’t check your shows.
      <button className="link-action" onClick={tracking.retry}>Retry</button></p>}
    {!result && !tracking.error && <Skeleton label="Loading your shows…" variant="rows" count={1} />}
    {rows.length > 0 && <div className="next-cards">
      {rows.map(row => <EpisodeCard key={row.item.id} {...row} />)}
    </div>}
    {rows.some(row => row.failed) && <button className="link-action"
      onClick={() => setAttempt(value => value + 1)}>Retry show details</button>}
    {!tracking.error && result && !result.rows.length && result.more && <p className="quiet-state">
      You’re caught up on your most recent shows.
      {!full && <RouteLink className="link-action" to={{ name: "library", status: "watching" }}>Check earlier shows</RouteLink>}
    </p>}
    {!tracking.error && !tracking.loading && result && !result.rows.length && !result.more && <p className="quiet-state">
      {following.length ? "You’re caught up. New episodes will appear here when they’re released." : "Log a TV episode to see what’s next."}
      <RouteLink className="link-action" to={{ name: "discover", media: "tv" }}>Discover TV shows</RouteLink>
    </p>}
    {full && result?.more && <button className="secondary load-next" onClick={() => setLimit(value => value + 12)}>Show more</button>}
  </section>;
}
