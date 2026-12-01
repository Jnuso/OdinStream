import { useEffect, useRef, useState, type ReactNode } from "react";
import { cachedCatalog } from "../data/catalogCache";
import type { createLibraryCache, SavedEntry } from "../data/libraryCache";
import type { createPreferencesCache } from "../data/preferencesCache";
import type { createRecommendationCaches, MediaType, TitleSummary } from "../data/social";
import Discover from "./Discover";
import Featured from "./Featured";
import Modal from "./Modal";
import Poster from "./Poster";
import ShowProgress from "./ShowProgress";
import Skeleton from "./Skeleton";

type Show = TitleSummary & { seasons: { season_number: number; name: string; episode_count: number }[] };

function ContinueCard({ entry, token, progressVersion, onOpenTitle, onChange }: {
  entry: SavedEntry; token: string; progressVersion: number; onOpenTitle: (type: MediaType, id: number) => void; onChange: () => void;
}) {
  const [title, setTitle] = useState<Show>();
  const [expanded, setExpanded] = useState(false);
  const [titleFailed, setTitleFailed] = useState(false);
  const [titleAttempt, setTitleAttempt] = useState(0);
  const cardButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let active = true;
    cachedCatalog<Show>(`/api/catalog/tv/${entry.tmdb_id}`)
      .then(data => { if (active) setTitle(data); })
      .catch(() => { if (active) setTitleFailed(true); });
    return () => { active = false; };
  }, [entry.tmdb_id, titleAttempt]);

  const name = title?.name ?? `TV show · TMDB ${entry.tmdb_id}`;
  return <ShowProgress token={token} entry={{ ...entry, title }} expanded={expanded} onActivityChange={onChange} version={progressVersion} quickMark quickFallback={cardButton}
    renderRow={(next, quickAction) => <article className="continue-item" aria-label={name}>
      <button ref={cardButton} className="continue-card" onClick={() => setExpanded(true)}>
      <Poster name={name} posterPath={title?.poster_path ?? null} size="w185" />
      <span className="continue-card-copy">
        <strong>{name}</strong>
        {title ? next : <small>{titleFailed ? "Couldn’t load show details." : "Loading show details…"}</small>}
        {entry.status === "paused" && <small>Paused</small>}
      </span>
      </button>
      {quickAction}
      {titleFailed && <button type="button" className="secondary" onClick={() => {
        setTitleFailed(false);
        setTitleAttempt(value => value + 1);
      }}>Retry show details</button>}
    </article>}
    renderPanel={panel => <Modal label={`${name} episode progress`} onClose={() => setExpanded(false)}>
      <h2>{name}</h2>
      {panel}
      <button className="secondary continue-details" onClick={() => { setExpanded(false); onOpenTitle("tv", entry.tmdb_id); }}>View title details</button>
    </Modal>} />;
}

function ContinueWatching({ token, cache, version, progressVersion, onOpenTitle, onOpenLibrary, onChange }: {
  token: string;
  cache: ReturnType<typeof createLibraryCache>["inProgress"];
  version: number;
  progressVersion: number;
  onOpenTitle: (type: MediaType, id: number) => void;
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
    (entry.status === "watching" || entry.status === "paused"));

  return <section className="continue-section" aria-labelledby="continue-heading">
    <div className="home-section-heading">
      <h2 id="continue-heading">Continue watching</h2>
      <button className="text-button" onClick={onOpenLibrary}>View library</button>
    </div>
    {error && <div className="continue-empty">
      <p role="alert">{shows?.length ? "Couldn’t refresh your in-progress shows." : "Couldn’t load your in-progress shows."}</p>
      <button className="secondary" onClick={() => { setError(false); setAttempt(value => value + 1); }}>Retry in-progress shows</button>
    </div>}
    {!shows ? !error && <Skeleton key={attempt} label="Loading in-progress shows…" variant="rows" count={1} waking />
      : shows.length ? <div className="continue-grid">{shows.map(entry => <ContinueCard key={entry.id}
          entry={entry} token={token} progressVersion={progressVersion} onOpenTitle={onOpenTitle} onChange={onChange} />)}</div>
      : !error && <p className="continue-empty muted">Set a show to Watching in your library to see its next episode here.</p>}
  </section>;
}

export default function Home({ token, library, libraryVersion, progressVersion, recommendations, preferences, streamingOverride,
  onStreamingChange, onOpenTitle, onOpenLibrary, onOpenTastes, onSignIn, onProgressChange, sentToYou }: {
  token: string | null;
  library: ReturnType<typeof createLibraryCache>;
  libraryVersion: number;
  progressVersion: number;
  recommendations?: ReturnType<typeof createRecommendationCaches>;
  preferences?: ReturnType<typeof createPreferencesCache>;
  streamingOverride?: boolean;
  onStreamingChange: (enabled: boolean) => void;
  onOpenTitle: (type: MediaType, id: number) => void;
  onOpenLibrary: () => void;
  onOpenTastes: () => void;
  onSignIn: () => void;
  onProgressChange: () => void;
  sentToYou?: ReactNode;
}) {
  const [hasServices, setHasServices] = useState(() => Boolean(preferences?.peekFresh()?.streaming_services?.length));
  const [servicesReady, setServicesReady] = useState(() => Boolean(preferences?.peekFresh()));
  useEffect(() => {
    if (!preferences) return;
    let active = true;
    preferences.load()
      .then(data => { if (active) setHasServices(Boolean(data.streaming_services?.length)); })
      .catch(() => {})
      .finally(() => { if (active) setServicesReady(true); });
    return () => { active = false; };
  }, [preferences]);

  return <div className="home-page">
    <div className="page-heading"><h1>Home</h1></div>
    {token ? <>
      <ContinueWatching token={token} cache={library.inProgress} version={libraryVersion} progressVersion={progressVersion}
        onOpenTitle={onOpenTitle} onOpenLibrary={onOpenLibrary} onChange={onProgressChange} />
      {sentToYou}
      {servicesReady || !preferences ? <Discover token={token} cache={recommendations} compact
        streamingOnly={streamingOverride ?? hasServices} onStreamingOnlyChange={onStreamingChange}
        onOpenTitle={onOpenTitle} onOpenAccount={onOpenTastes}
        onOpenFeatured={() => document.getElementById("trending")?.scrollIntoView?.({ block: "start" })} />
        : <section className="home-picks" aria-label="For you"><h2>For you</h2><Skeleton label="Loading recommendations…" variant="posters" /></section>}
    </> : <section className="home-sign-in">
      <p>Sign in for picks and to track what you watch.</p>
      <button className="primary" onClick={onSignIn}>Sign in</button>
    </section>}
    <Featured onOpenTitle={onOpenTitle} />
  </div>;
}
