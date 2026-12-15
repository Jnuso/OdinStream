import Tabs from "./Tabs";
import moreIcon from "../assets/more.svg";
import RouteLink from "./RouteLink";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../data/api";
import Poster from "./Poster";
import OverflowMenu from "./OverflowMenu";
import type { TitleSummary } from "../data/social";
import Skeleton from "./Skeleton";
import ShowProgress from "./ShowProgress";
import { cachedCatalog } from "../data/catalogCache";
import { createLibraryCache, fetchLibraryPage, libraryFilters, viewingStatusLabels, viewingStatuses,
  type LibraryFilter, type LibraryMedia, type SavedEntry as Entry } from "../data/libraryCache";

type Season = { season_number: number; name: string; episode_count: number };
type Title = Pick<TitleSummary, "name" | "poster_path" | "release_date" | "overview"> & { seasons: Season[]; next_episode_air_date?: string | null; series_status?: string };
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


export default function Library({ token, cache, version = 0, progressVersion, routeFilter, routeMedia, routeHidden, onFilter, onActivityChange, onBrowse, onSignIn, onImport, onReview }: {
  token: string | null;
  cache?: ReturnType<typeof createLibraryCache>;
  version?: number;
  progressVersion?: number;
  routeFilter?: LibraryFilter;
  routeMedia?: LibraryMedia;
  routeHidden?: boolean;
  onFilter?: (status: LibraryFilter, media?: LibraryMedia, hidden?: boolean) => void;
  onActivityChange?: () => void;
  onBrowse?: () => void;
  onSignIn?: () => void;
  onImport?: () => void;
  onReview?: (title: TitleSummary) => Promise<void>;
}) {
  const libraryCache = useMemo(() => cache ?? createLibraryCache(token), [cache, token]);
  const [localFilter, setFilter] = useState<LibraryFilter>("watching");
  const filter = routeFilter ?? localFilter;
  const [localMedia, setMedia] = useState<LibraryMedia>();
  const [localHidden, setHidden] = useState(false);
  const media = filter === "watching" ? undefined : onFilter ? routeMedia : localMedia;
  const hidden = filter === "watched" && (onFilter ? routeHidden === true : localHidden);
  const firstPage = libraryCache.page(filter, media, hidden);
  function changeFilter(status: LibraryFilter, type?: LibraryMedia, showHidden = false) {
    if (onFilter) onFilter(status, type, showHidden);
    else { setFilter(status); setMedia(type); setHidden(showHidden); }
    setExpanded(null);
  }
  const [revision, setRevision] = useState(0);
  const [loadedFilter, setLoadedFilter] = useState(() => firstPage.peek() ? firstPage : null);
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
  const [removed, setRemoved] = useState<LibraryEntry | null>(null);
  const libraryHeading = useRef<HTMLHeadingElement>(null);
  const headerMenu = useRef<HTMLDetailsElement>(null);
  const mounted = useRef(true);
  const writePending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!token) { setItems([]); setNextOffset(null); setLoading(false); return; }
    let active = true;
    setLoading(true); setPageError(""); setError("");
    firstPage.load().then(data => {
      if (active) { setItems(data.items); setNextOffset(data.next_offset ?? null); setLoadedFilter(firstPage); }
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
      const data = await fetchLibraryPage(token, filter, nextOffset, media, hidden);
      if (request !== pageRequest.current) return;
      setItems(previous => [...previous, ...data.items.filter(item => !previous.some(entry => entry.id === item.id))]);
      setNextOffset(data.next_offset ?? null);
    } catch (err) {
      if (request === pageRequest.current) setError(err instanceof Error ? err.message : "Could not load more titles.");
    } finally {
      if (request === pageRequest.current) setLoading(false);
    }
  }

  async function update(entry: Entry, status: string) {
    if (!token || writePending.current || loading) return;
    writePending.current = true;
    const trigger = document.activeElement;
    setBusy(entry.id); setError("");
    try {
      await api(`/api/me/saved-titles/${entry.id}`, token, { method: "PATCH", body: JSON.stringify({ status }) });
      libraryCache.invalidate();
      onActivityChange?.();
      if (!mounted.current) return;
      const movesGroup = (entry.status === "paused") !== (status === "paused");
      if ((!belongsToView(status) || movesGroup) && (document.activeElement === trigger || document.activeElement === document.body)) {
        libraryHeading.current?.focus();
      }
      setItems(previous => previous.flatMap(item => item.id !== entry.id ? [item]
        : belongsToView(status) ? [{ ...item, status }] : []));
      setRevision(value => value + 1);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Could not update title.");
    }
    finally { writePending.current = false; if (mounted.current) setBusy(null); }
  }
  function belongsToView(status: string) {
    if (filter === "watchlist") return status === "watchlist";
    if (filter === "watching") return status === "watching" || status === "paused";
    return hidden ? status === "dropped" : status === "watched" || status === "completed";
  }

  async function remove(entry: LibraryEntry) {
    if (!token || writePending.current || loading) return;
    writePending.current = true;
    const trigger = document.activeElement;
    setBusy(entry.id); setError("");
    try {
      await api(`/api/me/saved-titles/${entry.id}`, token, { method: "DELETE" });
      onActivityChange?.();
      libraryCache.invalidate();
      if (!mounted.current) return;
      setRevision(value => value + 1);
      setItems(previous => previous.filter(item => item.id !== entry.id));
      setRemoved(entry);
      if (document.activeElement === trigger || document.activeElement === document.body) libraryHeading.current?.focus({ preventScroll: true });
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Could not remove title."); }
    finally { writePending.current = false; if (mounted.current) setBusy(null); }
  }

  async function review(entry: LibraryEntry) {
    if (!onReview || !entry.title || writePending.current) return;
    writePending.current = true;
    setBusy(entry.id); setError("");
    try {
      await onReview({ ...entry.title, id: entry.tmdb_id, media_type: entry.media_type });
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Could not open the review.");
    } finally { writePending.current = false; if (mounted.current) setBusy(null); }
  }

  async function undo() {
    if (!token || writePending.current || loading || !removed) return;
    writePending.current = true;
    setBusy(removed.id); setError("");
    try {
      const { media_type, tmdb_id, status } = removed;
      await api("/api/me/saved-titles", token, { method: "POST", body: JSON.stringify({ media_type, tmdb_id, status }) });
      onActivityChange?.();
      libraryCache.invalidate();
      if (!mounted.current) return;
      setRemoved(null);
      setRevision(value => value + 1);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Could not restore title.");
    } finally { writePending.current = false; if (mounted.current) setBusy(null); }
  }

  const visible: LibraryEntry[] = loadedFilter !== firstPage ? [] :
    entries.filter(entry => belongsToView(entry.status))
      .map(entry => ({ ...entry, title: titles[catalogPath(entry)] ?? undefined }));
  const paused = visible.filter(item => item.status === "paused");
  const emptyCopy = hidden ? "No stopped shows" : {
    watchlist: "Your watchlist is empty", watching: "Nothing in progress yet", watched: "Nothing watched yet",
  }[filter];
  return <section className="library-page">
    <div className="page-heading">
      <div>
        <h1 ref={libraryHeading} tabIndex={-1}>My Library</h1>
        {token && <span className="library-count">
          {loadedFilter === firstPage
            ? <>{visible.length}{nextOffset !== null ? "+" : ""} {visible.length === 1 && nextOffset === null ? "title" : "titles"}</>
            : "\u00a0"}
        </span>}
      </div>
      {token && <OverflowMenu menuRef={headerMenu} className="library-row-menu" label="Library options"
        summaryClassName="secondary" summary={<img src={moreIcon} alt="" />}>
        <div className="library-row-menu-panel">
          <RouteLink to={{ name: "stats" }}>Viewing stats</RouteLink>
          {onImport && <button type="button" onClick={() => {
            if (headerMenu.current) headerMenu.current.open = false;
            headerMenu.current?.querySelector("summary")?.focus();
            onImport();
          }}>Import titles</button>}
        </div>
      </OverflowMenu>}
    </div>
    {!token ? <div className="empty"><p>Sign in to save titles and track what you watch.</p>
      {onSignIn && <button className="primary" onClick={onSignIn}>Sign in</button>}</div> : <>
      <Tabs className="library-tabs" label="Library views" active={filter} disabled={busy !== null}
        options={libraryFilters.map(([id, label]) => ({ id, label }))}
        onChange={value => changeFilter(value, value === filter && !hidden ? media : undefined)} />
      {filter !== "watching" && <div className="library-filters">
        <Tabs className="library-media-filters" label="Title type" active={hidden ? undefined : media ?? "all"} disabled={busy !== null}
          options={[{ id: "all", label: "All" }, { id: "movie", label: "Movies" }, { id: "tv", label: "Shows" }] as const}
          onChange={value => changeFilter(filter, value === "all" ? undefined : value, false)} />
        {filter === "watched" && <button type="button" className="secondary" aria-pressed={hidden}
          disabled={busy !== null} onClick={() => changeFilter(filter, hidden ? undefined : "tv", !hidden)}>Stopped</button>}
      </div>}
      {removed && <div className="library-undo">
        <span role="status">Removed {removed.title?.name ?? "title"}.</span>
        <button type="button" className="text-button" onClick={() => void undo()} disabled={!!busy || loading}>Undo</button>
      </div>}
      {error && <div role="alert"><p className="form-error">{error}</p>
        {pageError && <button className="secondary" onClick={() => setRevision(value => value + 1)}>Try again</button>}
      </div>}
      {(loading || loadedFilter !== firstPage && !error) && visible.length === 0 &&
        <Skeleton key={`${filter}-${revision}`} label="Loading library…" variant="rows" waking />}
      {!loading && !error && loadedFilter === firstPage && visible.length === 0 && nextOffset === null && <div className="empty">
        <h2>{emptyCopy}</h2>
        {filter === "watchlist" && !media && <>
          <p>Save a movie or show from Home or Search.</p>
          {onBrowse && <button className="primary" onClick={onBrowse}>Browse Home</button>}
        </>}
      </div>}
      <div className="library-list">{visible.filter(item => item.status !== "paused").map(renderEntry)}</div>
      {paused.length > 0 && <details className="library-paused">
        <summary>Paused, {paused.length}{nextOffset !== null ? "+" : ""} {paused.length === 1 && nextOffset === null ? "show" : "shows"}</summary>
        <div className="library-list">{paused.map(renderEntry)}</div>
      </details>}
      {loadedFilter === firstPage && nextOffset !== null && <button className="secondary library-load-more" disabled={loading || busy !== null}
        onClick={() => void loadMore()}>{loading ? "Loading more…" : "Load more"}</button>}
    </>}
  </section>;

  function renderEntry(item: LibraryEntry) {
    const mediaLabel = item.media_type === "tv" ? "Show" : "Movie";
    const year = item.title?.release_date?.match(/^\d{4}/)?.[0];
    const name = item.title?.name || `${mediaLabel} · TMDB ${item.tmdb_id}`;
    const airLabel = item.media_type === "tv" ? episodeAirLabel(item.title?.next_episode_air_date) : undefined;
    const isExpanded = expanded === item.id;
    const renderRow = (nextEpisode?: ReactNode, quickAction?: ReactNode) => <div className="library-row">
      <div className="library-title">
        <span className="library-status-badge">{viewingStatusLabels[item.status] ?? item.status}</span>
        {item.media_type === "tv" ? <button type="button" className="library-progress-trigger"
          aria-label={`Episode progress for ${name}`} aria-expanded={isExpanded}
          onClick={() => setExpanded(isExpanded ? null : item.id)}>
          <Poster name={name} posterPath={item.title?.poster_path ?? null} size="w342" />
        </button> : <RouteLink className="library-poster-link" aria-label={`Open ${name}`}
          to={{ name: "title", mediaType: item.media_type, id: item.tmdb_id }}>
          <Poster name={name} posterPath={item.title?.poster_path ?? null} size="w342" />
        </RouteLink>}
        <div>
          <RouteLink className="library-title-link" to={{ name: "title", mediaType: item.media_type, id: item.tmdb_id }}>{name}</RouteLink>
          {nextEpisode}
          {item.status !== "watching" && <small>{mediaLabel}{year && ", " + year}</small>}
          {airLabel && item.status === "watching" && <small><time dateTime={item.title?.next_episode_air_date ?? undefined}>{airLabel}</time></small>}
          {!item.title && (titles[catalogPath(item)] === null ? <>
            <small>Title details are unavailable. Your saved entry is intact.</small>
            <button type="button" className="text-button" onClick={() => retryTitle(item)}>Retry title details</button>
          </> : <small>Loading title details…</small>)}
        </div>
      </div>
      <div className="library-actions">
        {item.status === "watchlist" && <button className="primary" aria-disabled={!!busy || loading}
          onClick={() => void update(item, item.media_type === "tv" ? "watching" : "watched")}>
          {item.media_type === "tv" ? "Start watching" : "Mark watched"}
        </button>}
        {item.status === "watching" && quickAction}
        {(item.status === "watched" || item.status === "completed") && onReview && item.title &&
          <button className="secondary" disabled={!!busy} onClick={() => void review(item)}>Write review</button>}
        <LibraryRowMenu name={name} entry={item} disabled={!!busy || loading} expanded={isExpanded}
          onProgress={() => setExpanded(isExpanded ? null : item.id)}
          onStatus={status => void update(item, status)} onRemove={() => void remove(item)} />
      </div>
    </div>;
    const showNext = item.status === "watching";
    return <article className="library-entry" key={item.id}
      onTouchStart={event => {
        const touch = event.touches.length === 1 ? event.touches[0] : undefined;
        swipeStart.current = touch && !event.currentTarget.querySelector(".episode-progress") &&
          !(event.target instanceof Element && event.target.closest("button, summary, .library-row-menu-panel"))
          ? { x: touch.clientX, y: touch.clientY } : null;
      }}
      onTouchCancel={() => { swipeStart.current = null; }}
      onTouchEnd={event => {
        const start = swipeStart.current;
        swipeStart.current = null;
        const touch = event.changedTouches[0];
        if (!start || !touch || busy || loading) return;
        const dx = touch.clientX - start.x;
        if (Math.abs(dx) < 70 || Math.abs(dx) < 2 * Math.abs(touch.clientY - start.y)) return;
        if (dx < 0) {
          const menu = event.currentTarget.querySelector<HTMLDetailsElement>(".library-row-menu");
          if (menu) menu.open = true;
        } else if (item.media_type === "movie" && item.status === "watchlist") void update(item, "watched");
      }}>
      {token && item.media_type === "tv" && (showNext || isExpanded)
        ? <ShowProgress entry={item} token={token} expanded={isExpanded} renderRow={renderRow}
            libraryRow showNext={showNext} quickMark={showNext && !isExpanded} onActivityChange={onActivityChange} version={progressVersion} />
        : renderRow()}
    </article>;
  }
}

function LibraryRowMenu({ name, entry, disabled, expanded, onProgress, onStatus, onRemove }: {
  name: string; entry: Entry; disabled: boolean; expanded: boolean;
  onProgress: () => void; onStatus: (status: string) => void; onRemove: () => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const statuses = entry.media_type === "tv"
    ? ["paused", "dropped", "watchlist", "watching", "completed"]
    : viewingStatuses.movie;
  const labels: Record<string, string> = {
    watchlist: "Move to watchlist", watching: entry.status === "paused" || entry.status === "dropped" ? "Resume watching" : "Move to watching",
    completed: "Mark show finished", watched: "Mark watched", paused: "Pause", dropped: "Stop watching",
  };
  function select(action: () => void) {
    if (menu.current) menu.current.open = false;
    menu.current?.querySelector("summary")?.focus();
    action();
  }
  return <OverflowMenu menuRef={menu} className="library-row-menu" label={`Actions for ${name}`}
    summaryClassName="secondary" summary={<img src={moreIcon} alt="" />}>
    <div className="library-row-menu-panel">
      {statuses.filter(status => status !== entry.status
        && (status !== "paused" && status !== "dropped" || entry.status === "watching" || entry.status === "paused")
        && !(entry.status === "watchlist" && (status === "watching" || status === "watched"))).map(status =>
        <button type="button" key={status} disabled={disabled}
          onClick={() => select(() => onStatus(status))}>{labels[status]}</button>)}
      {entry.media_type === "tv" && <button type="button" aria-expanded={expanded}
        onClick={() => select(onProgress)}>{expanded ? "Hide episode progress" : "Episode progress"}</button>}
      <button type="button" className="library-menu-remove" disabled={disabled} onClick={() => select(onRemove)}>Remove from library</button>
    </div>
  </OverflowMenu>;
}
