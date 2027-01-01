import { useEffect, useRef, useState, type ReactNode } from "react";
import { cachedCatalog, catalogImageUrl } from "../data/catalogCache";
import type { createLibraryCache, SavedEntry } from "../data/libraryCache";
import { useServicesFilter } from "./ServicesFilterContext";
import type { createRecommendationCaches, TitleSummary } from "../data/social";
import Picks from "./Picks";
import RouteLink from "./RouteLink";
import ProviderBadge from "./ProviderBadge";
import Poster from "./Poster";
import ShowProgress from "./ShowProgress";
import Skeleton from "./Skeleton";

type Show = TitleSummary & {
  backdrop_path?: string | null;
  availability?: { flatrate?: string[] };
  series_status?: string;
  seasons: { season_number: number; name: string; episode_count: number }[];
};

function ContinueCard({ entry, token, progressVersion, onChange }: {
  entry: SavedEntry; token: string; progressVersion: number; onChange: () => void;
}) {
  const [title, setTitle] = useState<Show>();
  const [titleFailed, setTitleFailed] = useState(false);
  const [titleAttempt, setTitleAttempt] = useState(0);
  const cardButton = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    let active = true;
    cachedCatalog<Show>(`/api/catalog/tv/${entry.tmdb_id}`)
      .then(data => { if (active) setTitle(data); })
      .catch(() => { if (active) setTitleFailed(true); });
    return () => { active = false; };
  }, [entry.tmdb_id, titleAttempt]);

  const name = title?.name ?? `TV show · TMDB ${entry.tmdb_id}`;
  return <ShowProgress token={token} entry={{ ...entry, title }} expanded={false} onActivityChange={onChange} version={progressVersion} quickMark quickFallback={cardButton}
    renderRow={(next, quickAction, stillPath) => {
      const artwork = stillPath || title?.backdrop_path;
      return <article className="continue-item" aria-label={name}>
        <RouteLink ref={cardButton} className="continue-card" to={{ name: "title", mediaType: "tv", id: entry.tmdb_id, section: "progress" }}>
          {artwork ? <img className="episode-art" alt="" src={catalogImageUrl(artwork, "w780")} loading="lazy" />
            : <Poster name={name} posterPath={title?.poster_path ?? null} size="w342" />}
          <ProviderBadge mediaType="tv" id={entry.tmdb_id} providers={title?.availability?.flatrate ?? []} />
          <span className="continue-card-copy">
            <strong>{name}</strong>
            {title ? next : <small>{titleFailed ? "Couldn’t load show details." : "Loading show details…"}</small>}
          </span>
        </RouteLink>
        {quickAction}
        {titleFailed && <button type="button" className="secondary" onClick={() => {
          setTitleFailed(false);
          setTitleAttempt(value => value + 1);
        }}>Retry show details</button>}
      </article>;
    }} />;
}

function ContinueWatching({ token, cache, version, progressVersion, onOpenLibrary, onChange }: {
  token: string;
  cache: ReturnType<typeof createLibraryCache>["inProgress"];
  version: number;
  progressVersion: number;
  onOpenLibrary: () => void;
  onChange: () => void;
}) {
  const [entries, setEntries] = useState(() => cache.peek()?.items);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    cache.load().then(data => { if (active) { setEntries(data.items); setError(false); } })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [cache, attempt, version]);
  const shows = entries?.filter(entry => entry.media_type === "tv" &&
    entry.status === "watching");

  return <section className="continue-section" aria-labelledby="continue-heading">
    <div className="home-section-heading">
      <h2 id="continue-heading">Up next</h2>
      <button className="text-button" onClick={onOpenLibrary}>View library</button>
    </div>
    {error && <div className="continue-empty">
      <p role="alert">{shows?.length ? "Couldn’t refresh your in-progress shows." : "Couldn’t load your in-progress shows."}</p>
      <button className="secondary" onClick={() => { setError(false); setAttempt(value => value + 1); }}>Retry in-progress shows</button>
    </div>}
    {!shows ? !error && <Skeleton key={attempt} label="Loading in-progress shows…" variant="rows" count={1} waking />
      : shows.length ? <div className="continue-grid">{shows.map(entry => <ContinueCard key={entry.id}
          entry={entry} token={token} progressVersion={progressVersion} onChange={onChange} />)}</div>
      : !error && <p className="continue-empty muted">Set a show to Watching in your Library to see it in Up next.</p>}
  </section>;
}

export default function Home({ token, library, libraryVersion, progressVersion, recommendations, onOpenLibrary, onSignIn, onProgressChange, sentToYou }: {
  token: string | null;
  library: ReturnType<typeof createLibraryCache>;
  libraryVersion: number;
  progressVersion: number;
  recommendations?: ReturnType<typeof createRecommendationCaches>;
  onOpenLibrary: () => void;
  onSignIn: () => void;
  onProgressChange: () => void;
  sentToYou?: ReactNode;
}) {
  const services = useServicesFilter();

  return <div className="home-page">
    <div className="page-heading"><h1>Home</h1></div>
    {token ? <>
      <ContinueWatching token={token} cache={library.inProgress} version={libraryVersion} progressVersion={progressVersion}
        onOpenLibrary={onOpenLibrary} onChange={onProgressChange} />
      {sentToYou}
    </> : <section className="home-sign-in">
      <p>Sign in for personalized picks and to track what you watch.</p>
      <button className="primary" onClick={onSignIn}>Sign in</button>
    </section>}
    {!token || services?.ready !== false ? <Picks token={token} cache={recommendations} />
      : <section className="home-picks" aria-label="Picks"><h2>Picks</h2><Skeleton label="Loading picks…" variant="posters" /></section>}
  </div>;
}
