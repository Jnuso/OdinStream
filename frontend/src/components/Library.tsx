import Tabs from "./Tabs";
import RouteLink from "./RouteLink";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../data/api";
import Poster from "./Poster";
import Modal from "./Modal";
import Skeleton from "./Skeleton";
import ShowProgress from "./ShowProgress";
import { cachedCatalog } from "../data/catalogCache";
import { createLibraryCache, fetchLibraryPage, libraryFilters, viewingStatuses, viewingStatusLabels as statusLabels,
  type LibraryFilter, type SavedEntry as Entry } from "../data/libraryCache";

type Season = { season_number: number; name: string; episode_count: number };
type Title = { name: string; poster_path: string | null; seasons: Season[]; next_episode_air_date?: string | null };
type LibraryEntry = Entry & { title?: Title };

function episodeAirLabel(value?: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  const today = new Date();
  const first = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const date = new Date(`${value}T00:00:00Z`);
  const days = (date.getTime() - first) / 86_400_000;
  if (!Number.isFinite(days) || days < 0 || date.toISOString().slice(0, 10) !== value) return;
  return days === 0 ? "New episode today" : `New episode ${new Intl.DateTimeFormat(undefined, {
    ...(days <= 6 ? { weekday: "long" } : {
      month: "short", day: "numeric", ...(date.getUTCFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
    }), timeZone: "UTC",
  }).format(date)}`;
}

function catalogPath(entry: Entry) {
  return `/api/catalog/${entry.media_type}/${entry.tmdb_id}`;
}


export default function Library({ token, cache, version = 0, progressVersion, routeFilter, onFilter, onActivityChange, onBrowse, onSignIn, onImport, onStats }: {
  token: string | null;
  cache?: ReturnType<typeof createLibraryCache>;
  version?: number;
  progressVersion?: number;
  routeFilter?: LibraryFilter;
  onFilter?: (status: LibraryFilter) => void;
  onActivityChange?: () => void;
  onBrowse?: () => void;
  onSignIn?: () => void;
  onImport?: () => void;
  onStats?: () => void;
}) {
  const libraryCache = useMemo(() => cache ?? createLibraryCache(token), [cache, token]);
  const [localFilter, setFilter] = useState<LibraryFilter>("all");
  const filter = routeFilter ?? localFilter;
  const firstPage = libraryCache.pages[filter];
  const [revision, setRevision] = useState(0);
  const [loadedFilter, setLoadedFilter] = useState<LibraryFilter | null>(firstPage.peek() ? filter : null);
  const [entries, setItems] = useState<Entry[]>(() => firstPage.peek()?.items ?? []);
  const [titles, setTitles] = useState<Partial<Record<string, Title | null>>>({});
  const [loading, setLoading] = useState(!!token && !firstPage.peek());
  const [nextOffset, setNextOffset] = useState<number | null>(() => firstPage.peek()?.next_offset ?? null);
  const pageRequest = useRef(0);
  const [actionError, setError] = useState("");
  const [pageError, setPageError] = useState("");
  const error = pageError || actionError;
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [removing, setRemoving] = useState<LibraryEntry | null>(null);
  const [removalNotice, setRemovalNotice] = useState("");
  const cancelRemoval = useRef<HTMLButtonElement>(null);
  const libraryHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterRemoval = useRef(false);
  const mounted = useRef(true);
  const writePending = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!removing && focusAfterRemoval.current) {
      focusAfterRemoval.current = false;
      libraryHeading.current?.focus();
    }
  }, [removing]);

  useEffect(() => {
    if (!token) { setItems([]); setNextOffset(null); setLoading(false); return; }
    let active = true;
    setLoading(true); setPageError(""); setError("");
    firstPage.load().then(data => {
      if (active) { setItems(data.items); setNextOffset(data.next_offset ?? null); setLoadedFilter(filter); }
    }).catch(err => { if (active) setPageError(err instanceof Error ? err.message : "Could not load your library."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; pageRequest.current += 1; };
  }, [firstPage, token, version, filter, revision]);

  useEffect(() => {
    let active = true;
    for (const entry of entries) {
      const path = catalogPath(entry);
      cachedCatalog<Title>(path).catch(() => null).then(title => {
        if (active) setTitles(previous => previous[path] === title ? previous : { ...previous, [path]: title });
      });
    }
    return () => { active = false; };
  }, [entries]);

  function retryTitle(entry: Entry) {
    const path = catalogPath(entry);
    setTitles(previous => ({ ...previous, [path]: undefined }));
    void cachedCatalog<Title>(path).catch(() => null).then(title => {
      setTitles(previous => ({ ...previous, [path]: title }));
    });
  }

  async function loadMore() {
    if (!token || nextOffset === null || loading || busy) return;
    const request = ++pageRequest.current;
    setLoading(true); setError("");
    try {
      const data = await fetchLibraryPage(token, filter, nextOffset);
      if (request !== pageRequest.current) return;
      setItems(previous => [...previous, ...data.items.filter(item => !previous.some(entry => entry.id === item.id))]);
      setNextOffset(data.next_offset ?? null);
    } catch (err) {
      if (request === pageRequest.current) setError(err instanceof Error ? err.message : "Could not load more titles.");
    } finally {
      if (request === pageRequest.current) setLoading(false);
    }
  }

  async function update(entry: Entry, status: string, trigger: HTMLSelectElement) {
    if (!token || writePending.current || loading) return;
    writePending.current = true;
    setBusy(entry.id); setError("");
    try {
      await api(`/api/me/saved-titles/${entry.id}`, token, { method: "PATCH", body: JSON.stringify({ status }) });
      libraryCache.invalidate();
      if (!mounted.current) return;
      onActivityChange?.();
      if (filter !== "all" && filter !== status && document.activeElement === trigger) libraryHeading.current?.focus();
      setItems(previous => previous.flatMap(item => item.id !== entry.id ? [item]
        : filter === "all" || filter === status ? [{ ...item, status }] : []));
      setRevision(value => value + 1);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Could not update title.");
    }
    finally { writePending.current = false; if (mounted.current) setBusy(null); }
  }
  async function remove(entry: LibraryEntry) {
    if (!token || writePending.current || loading) return;
    writePending.current = true;
    setBusy(entry.id); setError("");
    try {
      await api(`/api/me/saved-titles/${entry.id}`, token, { method: "DELETE" });
      libraryCache.invalidate();
      if (!mounted.current) return;
      onActivityChange?.();
      setRevision(value => value + 1);
      setItems(previous => previous.filter(item => item.id !== entry.id));
      setRemovalNotice(entry.title?.name ? `Removed ${entry.title.name} from your library.` : "Removed the title from your library.");
      focusAfterRemoval.current = true;
      setRemoving(null);
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Could not remove title."); }
    finally { writePending.current = false; if (mounted.current) setBusy(null); }
  }

  const visible: LibraryEntry[] = loadedFilter !== filter ? [] :
    entries.map(entry => ({ ...entry, title: titles[catalogPath(entry)] ?? undefined }));
  const emptyCopy = filter === "all" ? "Nothing saved yet" : `No titles marked ${statusLabels[filter].toLowerCase()}`;
  return <section className="library-page">
    <div className="page-heading">
      <div>
        <h1 ref={libraryHeading} tabIndex={-1}>My Library</h1>
        <p>A home for everything you’re watching, saving, and coming back to.</p>
      </div>
      {token && loadedFilter === filter && <span className="library-count">
        {visible.length}{nextOffset !== null ? "+" : ""} {visible.length === 1 && nextOffset === null ? "title" : "titles"}
      </span>}
      {token && onStats && <button type="button" className="secondary" onClick={onStats}>Viewing stats</button>}
    </div>
    {!token ? <div className="empty"><p>Sign in to save titles and track what you watch.</p>
      {onSignIn && <button className="primary" onClick={onSignIn}>Sign in</button>}</div> : <>
      <Tabs className="library-tabs" label="Library views" active={filter} disabled={busy !== null}
        options={libraryFilters.map(([id, label]) => ({ id, label }))}
        onChange={value => { (onFilter ?? setFilter)(value); setExpanded(null); }} />
      <div role="status">{removalNotice && <p>{removalNotice}</p>}</div>
      {error && <div role="alert"><p className="form-error">{error}</p>
        {pageError && <button className="secondary" onClick={() => setRevision(value => value + 1)}>Try again</button>}
      </div>}
      {(loading || loadedFilter !== filter && !error) && visible.length === 0 &&
        <Skeleton key={`${filter}-${revision}`} label="Loading library…" variant="rows" waking />}
      {!loading && !error && loadedFilter === filter && visible.length === 0 && <div className="empty">
        <h2>{emptyCopy}</h2>
        {filter === "all" && <>
          <p>Save a movie or show from Home or Search.</p>
          {onBrowse && <button className="primary" onClick={onBrowse}>Browse Home</button>}
          {onImport && <button className="secondary library-import-link" onClick={onImport}>Import from Letterboxd or Trakt</button>}
        </>}
      </div>}
      <div className="library-list">{visible.map(item => {
        const mediaLabel = item.media_type === "tv" ? "TV show" : "Movie";
        const name = item.title?.name || `${mediaLabel} · TMDB ${item.tmdb_id}`;
        const airLabel = item.media_type === "tv" ? episodeAirLabel(item.title?.next_episode_air_date) : undefined;
        const isExpanded = expanded === item.id;
        const renderRow = (nextEpisode?: ReactNode) => <div className="library-row">
          <div className="library-title">
            <Poster name={name} posterPath={item.title?.poster_path ?? null} size="w185" />
            <div>
              <RouteLink className="library-title-link" to={{ name: "title", mediaType: item.media_type, id: item.tmdb_id }}>{name}</RouteLink>
              <small>{mediaLabel}</small>
              {airLabel && <small><time dateTime={item.title?.next_episode_air_date ?? undefined}>{airLabel}</time></small>}
              {nextEpisode}
              {!item.title && (titles[catalogPath(item)] === null ? <>
                <small>Title details are unavailable. Your saved entry is intact.</small>
                <button type="button" className="text-button" onClick={() => retryTitle(item)}>Retry title details</button>
              </> : <small>Loading title details…</small>)}
            </div>
          </div>
          <div className="library-actions">
            <select className="library-status" aria-label={`Status for ${item.title?.name || item.tmdb_id}`} value={item.status}
              aria-disabled={busy !== null || loading} onChange={event => void update(item, event.target.value, event.currentTarget)}>
              {viewingStatuses[item.media_type].map(status => <option key={status} value={status}>{statusLabels[status]}</option>)}
            </select>
            {item.media_type === "tv" && <button className="secondary" aria-expanded={isExpanded}
              onClick={() => setExpanded(isExpanded ? null : item.id)}>Episode progress</button>}
            <button className="library-remove" disabled={busy !== null || loading} onClick={() => {
              setRemovalNotice("");
              setRemoving(item);
            }}>Remove</button>
          </div>
        </div>;
        const showNext = item.status === "watching" || item.status === "paused";
        return <article className="library-entry" key={item.id}>
          {item.media_type === "tv" && (showNext || isExpanded)
            ? <ShowProgress entry={item} token={token} expanded={isExpanded} renderRow={renderRow}
                showNext={showNext} onActivityChange={onActivityChange} version={progressVersion} />
            : renderRow()}
        </article>;
      })}</div>
      {loadedFilter === filter && nextOffset !== null && <button className="secondary library-load-more" disabled={loading || busy !== null}
        onClick={() => void loadMore()}>{loading ? "Loading more…" : "Load more"}</button>}
      {removing && <Modal label="Remove saved title" initialFocus={cancelRemoval} closeDisabled={busy !== null}
        onClose={() => setRemoving(null)}>
        <h2>Remove {removing.title?.name || "this title"}?</h2>
        <p className="muted">This removes it from your library. Your episode history, rating, and review are kept.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="confirmation-actions">
          <button ref={cancelRemoval} type="button" className="secondary" disabled={busy !== null}
            onClick={() => setRemoving(null)}>Cancel</button>
          <button type="button" className="primary" aria-disabled={busy !== null}
            onClick={() => void remove(removing)}>{busy ? "Removing…" : "Remove title"}</button>
        </div>
      </Modal>}
    </>}
  </section>;
}
