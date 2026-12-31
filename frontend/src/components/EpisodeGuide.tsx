import { useEffect, useState, type ReactNode } from "react";
import { useAppContext } from "../AppContext";
import { seasonEpisodes, hasAired, type Episode } from "../data/episodes";
import { usePage } from "../data/usePage";
import { episodeLabel } from "../data/tracking";
import type { Details } from "../pages/useTitlePageData";
import { useTracking } from "./TrackingContext";
import { Artwork } from "./MediaCard";
import Skeleton from "./Skeleton";

export default function EpisodeGuide({ show, extra }: {
  show: Details; extra?: (episode: Episode, season: number) => ReactNode;
}) {
  const { caches } = useAppContext();
  const tracking = useTracking();
  const entry = tracking.item(show);
  const [selected, setSelected] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ season: number; rows?: Episode[]; error?: string }>();
  const [expanded, setExpanded] = useState<number>();
  const season = selected ?? show.seasons.find(s => s.season_number === entry?.season_number)?.season_number
    ?? show.seasons.find(s => s.season_number > 0)?.season_number ?? show.seasons[0]?.season_number;
  const active = result?.season === season ? result : undefined;
  const entryId = entry?.entry_id;
  const progress = usePage(entryId ? caches.tracking?.episodes(entryId) : undefined, caches.libraryVersion);
  useEffect(() => {
    if (season === undefined) return;
    let current = true;
    seasonEpisodes(show.id, season).then(rows => {
      if (current) setResult({ season, rows });
    }, error => { if (current) setResult({ season, error: error.message || "Couldn’t load episodes." }); });
    return () => { current = false; };
  }, [show.id, season, attempt]);

  if (!show.seasons.length) return <p className="muted">No episodes are listed yet.</p>;
  const released = active?.rows?.filter(row => hasAired(row, season, show.last_episode_to_air)) ?? [];
  return <section className="episode-guide" aria-label="Episodes">
    <div className="shelf-heading">
      <h2>Episodes</h2>
      <select className="field-control" aria-label="Season" value={season} onChange={event => {
        setSelected(Number(event.target.value));
        setExpanded(undefined);
      }}>
        {show.seasons.map(s => <option key={s.season_number} value={s.season_number}>{s.name}</option>)}
      </select>
    </div>
    {(active?.error || progress.error) && <p role="alert">{active?.error || "Couldn’t check your progress."}{" "}
      <button className="link-action" onClick={() => {
        if (progress.error) progress.retry();
        if (active?.error) setAttempt(n => n + 1);
      }}>Retry</button></p>}
    {!active && <Skeleton label="Loading episodes…" variant="episodes" count={3} />}
    {active?.rows?.length === 0 && <p className="muted">No episodes available for this season.</p>}
    {released.length > 1 && <div className="episode-tools">
      <span className="muted">{released.length} available</span>
      <button type="button" className="link-action"
        disabled={tracking.loading || progress.loading || !!progress.error || !!tracking.error || tracking.pending(show)}
        onClick={() => tracking.open({ view: "select", title: show, season, episodes: released,
          watched: progress.data ?? new Set() })}>Select episodes</button>
    </div>}
    <ol>{active?.rows?.map(row => {
      const number = row.episode_number;
      const label = episodeLabel(season, number);
      const done = progress.data?.has(label);
      const title = row.name || `Episode ${number}`;
      const more = extra || row.overview;
      const upcoming = !hasAired(row, season, show.last_episode_to_air);
      return <li key={number}>
        <div className="episode-row">
          <span className="episode-index">{String(number).padStart(2, "0")}</span>
          {!extra && <div className="episode-image"><Artwork src={row.still_path || show.backdrop_path} name={show.name} /></div>}
          <div className="episode-text">
            {more ? <button type="button" className="plain-title" aria-expanded={expanded === number}
              onClick={() => setExpanded(expanded === number ? undefined : number)}>{title}</button> : <strong>{title}</strong>}
            <small>{[label, row.runtime ? `${row.runtime} min` : "", done ? "Watched" : ""].filter(Boolean).join(" · ")}</small>
          </div>
          {upcoming ? <span className="muted">{row.air_date || "Upcoming"}</span>
            : <button type="button" className="link-action" disabled={tracking.pending(show)}
              aria-label={`${done ? "Log rewatch" : "Mark watched"} · ${label} · ${title}`}
              onClick={() => tracking.log(show, { season_number: season, episode_number: number })}>
              {done ? "Log rewatch" : "Mark watched"}
            </button>}
        </div>
        {expanded === number && <div className="episode-more">
          {row.overview && <p>{row.overview}</p>}
          {extra?.(row, season)}
        </div>}
      </li>;
    })}</ol>
  </section>;
}
