import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useAppContext } from "../AppContext";
import { isDemo } from "../data/demoMode";
import { MediaFilters, PosterShelf } from "../components/Browse";
import ContinueWatching from "../components/ContinueWatching";
import MediaCard from "../components/MediaCard";
import NavIcon from "../components/NavIcon";
import RouteLink from "../components/RouteLink";
import Timeline from "../components/Timeline";
import { useTracking } from "../components/TrackingContext";
import { api } from "../data/api";
import { collectionItems } from "../data/collections";
import { navigateRoute } from "../data/navigation";
import { type CollectionSort, type LibraryRoute } from "../data/routes";
import { asTitle, titleKey, type LibraryItem } from "../data/tracking";
import { usePage } from "../data/usePage";

const tabs = [["watchlist", "Watchlist"], ["watched", "Watched"], ["ratings", "Ratings"], ["favorites", "Favorites"]] as const;

function LibraryOverview() {
  const { caches } = useAppContext();
  const { items, loading } = useTracking();
  const queue = collectionItems(items, { name: "library", status: "watchlist" });
  const favorites = collectionItems(items, { name: "library", status: "favorites" });
  const weekly = usePage(caches.tracking?.stats("week"), caches.statsVersion);
  const count = items.filter(item => item.rating != null).length;
  return <div className="library-overview">
    <section>
      <div className="shelf-heading"><h2>Watchlist</h2>
        <RouteLink className="link-action" to={{ name: "library", status: "watchlist" }} aria-label="View all Watchlist">View all</RouteLink>
      </div>
      {loading || queue.length > 0 ? <PosterShelf label="Watchlist" items={queue.slice(0, 8).map(asTitle)} variant="art" loading={loading} />
        : <p className="quiet-state">Save movies and shows here with + Watchlist.
          <RouteLink className="link-action" to={{ name: "discover" }}>Discover titles</RouteLink></p>}
    </section>
    <div className="overview-panels">
      <section>
        <div className="shelf-heading"><h2><RouteLink to={{ name: "library", status: "watched" }}>Recently watched</RouteLink></h2>
          <RouteLink className="link-action" to={{ name: "library", status: "watched", timeline: true }}>Full history</RouteLink>
        </div>
        <Timeline query={{ limit: 3 }} />
      </section>
      <section>
        <div className="shelf-heading"><h2>Favorites</h2>
          <RouteLink className="link-action" to={{ name: "library", status: "favorites" }} aria-label="View all Favorites">View all</RouteLink>
        </div>
        {loading || favorites.length ? <PosterShelf label="Favorites" items={favorites.slice(0, 4).map(asTitle)} variant="art" loading={loading} />
          : <p className="quiet-state">Add a favorite from a title’s menu.</p>}
        <RouteLink className="rating-summary" to={{ name: "library", status: "ratings" }}>
          <div><strong>Your ratings</strong><small>{weekly.data?.rating != null ? `${weekly.data.rating.toFixed(1)} average this week`
            : `${count} rated ${count === 1 ? "title" : "titles"}`}</small></div>
          <span className="link-action">View ratings</span>
        </RouteLink>
      </section>
    </div>
  </div>;
}

function SelectionBar({ items, done }: { items: LibraryItem[]; done: () => void }) {
  const { token, caches } = useAppContext();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function apply(target: "watchlist" | "favorite-titles") {
    if (!token || busy) return;
    setBusy(true);
    setError("");
    let failures = 0;
    for (const title of items) {
      if (target === "watchlist" ? title.queued_at : title.favorite_at) continue;
      try { await api(`/api/me/${target}/${title.media_type}/${title.id}`, token, { method: "PUT" }); }
      catch { failures++; }
    }
    if (target === "watchlist") caches.refreshLibrary();
    else caches.refreshFavorites();
    setBusy(false);
    if (!failures) done();
    else setError(`Couldn’t update ${failures} of ${items.length} titles. Retry to finish.`);
  }
  return <div className="selection-bar">
    <strong>{items.length} titles selected</strong>
    <button className="secondary" disabled={busy || !items.length} onClick={() => void apply("watchlist")}>Add to Watchlist</button>
    <button className="secondary" disabled={busy || !items.length} onClick={() => void apply("favorite-titles")}>Add to Favorites</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

function CollectionView({ route }: { route: LibraryRoute }) {
  const { caches } = useAppContext();
  const tracking = useTracking();
  const [selected, setSelected] = useState<Set<string>>();
  const [expanded, setExpanded] = useState<{ key: string; limit: number }>();
  const [draft, setDraft] = useState<{ original?: string; text: string }>();
  const query = draft && draft.original === route.q ? draft.text : route.q ?? "";
  const { status, media, timeline, unrated } = route;
  const watched = status === "watched";
  const label = tabs.find(([key]) => key === status)?.[1] ?? "Library";
  // Filter the local index immediately. Only history requests and the URL need debouncing.
  const items = useMemo(() => timeline ? [] : collectionItems(tracking.items, { ...route, q: query }),
    [tracking.items, route, timeline, query]);
  const sort = route.sort ?? (status === "ratings" && !unrated ? "rating" : "recent");
  const filterKey = JSON.stringify([media, query, sort, unrated]);
  const limit = expanded?.key === filterKey ? expanded.limit : 48;
  const commitQuery = useEffectEvent((text: string) => {
    navigateRoute({ ...route, q: text || undefined }, true);
    setDraft(undefined);
  });
  useEffect(() => {
    if (!draft || draft.original !== route.q) return;
    const timer = window.setTimeout(() => commitQuery(draft.text), 200);
    return () => clearTimeout(timer);
  }, [draft, route.q]);
  function toggle(key: string) {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
  }
  return <div className="collection-view">
    <div className="collection-toolbar">
      <nav className="collection-tabs" aria-label="Library collections">
        {tabs.map(([key, text]) => <RouteLink key={key} to={{ name: "library", status: key }}
          aria-current={key === status ? "page" : undefined}>{text}</RouteLink>)}
      </nav>
      {watched && <div className="controls-line">
        <div className="chips" role="group" aria-label="Watched view">
          <RouteLink to={{ ...route, timeline: false, hidden: false }} aria-current={!timeline ? "page" : undefined}>Collection</RouteLink>
          <RouteLink to={{ ...route, timeline: true, hidden: false }} aria-current={timeline ? "page" : undefined}>Timeline</RouteLink>
        </div>
        <button className="link-action" aria-pressed={!!selected} onClick={() => setSelected(selected ? undefined : new Set())}>
          {selected ? "Cancel" : "Select"}
        </button>
      </div>}
      {status === "ratings" && <div className="chips">
        <button aria-pressed={!unrated} onClick={() => navigateRoute({ ...route, unrated: false })}>Rated</button>
        <button aria-pressed={!!unrated} onClick={() => navigateRoute({ ...route, unrated: true })}>Unrated</button>
      </div>}
    </div>
    <div className="collection-toolbar">
      <MediaFilters value={media} change={value => navigateRoute({ ...route, media: value })} />
      <div className="controls-line collection-tools">
        <label className="search-field"><NavIcon name="search" />
          <input type="search" maxLength={200} value={query} aria-label={`Search ${label}`}
            placeholder={`Search ${timeline ? "history" : label.toLowerCase()}`} onChange={event => setDraft({ original: route.q, text: event.target.value })} />
        </label>
        <select className="field-control" aria-label="Sort collection" value={sort}
          onChange={event => navigateRoute({ ...route, sort: event.target.value as CollectionSort })}>
          <option value="recent">Most recent</option><option value="oldest">Oldest first</option>
          <option value="name">Title A–Z</option><option value="rating">Highest rated</option>
        </select>
      </div>
    </div>
    {selected && <SelectionBar items={tracking.items.filter(item => selected.has(titleKey(item)))} done={() => setSelected(undefined)} />}
    {timeline ? <Timeline key={`${media}-${route.q}-${sort}-${caches.statsVersion}`}
      query={{ media, q: route.q, sort }} selection={selected} toggle={toggle} /> :
      tracking.loading ? <PosterShelf items={[]} label={label} loading /> :
        !items.length ? <p className="quiet-state">{media || query ? "No titles match these filters." : `No titles in ${label} yet.`}
          <RouteLink className="link-action" to={{ name: "discover" }}>Discover titles</RouteLink></p>
          : <>
            <div className="media-grid" aria-label={label} role="group">
              {items.slice(0, limit).map(item => <MediaCard key={titleKey(item)} title={asTitle(item)}
                variant={status === "watchlist" ? "watchlist" : "personal"} selected={selected?.has(titleKey(item))}
                onSelect={selected ? () => toggle(titleKey(item)) : undefined} />)}
            </div>
            {items.length > limit && <button className="secondary load-next" onClick={() => setExpanded({ key: filterKey, limit: limit + 48 })}>Show more</button>}
          </>}
  </div>;
}

export default function LibraryPage({ route }: { route: LibraryRoute }) {
  const { openLibraryImport } = useAppContext();
  const tracking = useTracking();
  return <section className="personal-page my-library">
    <div className="personal-heading">
      <h1><RouteLink to={{ name: "library" }}>My Library</RouteLink></h1>
      <RouteLink className="secondary" to={{ name: "stats" }}>Statistics <span aria-hidden="true">›</span></RouteLink>
    </div>
    {tracking.error && <p className="quiet-state" role="alert">Couldn’t load your library.
      <button className="link-action" onClick={tracking.retry}>Try again</button></p>}
    {route.status === "watching" ? <>
      <div className="shelf-heading"><h2>Continue watching</h2>
        <RouteLink className="link-action" to={{ name: "library", status: "watched", timeline: true }}>Full history</RouteLink></div>
      <ContinueWatching full />
    </> : route.status ? <CollectionView key={route.status} route={route} /> : <LibraryOverview />}
    <div className="library-links">
      {route.status && <RouteLink className="link-action" to={{ name: "library" }}>‹ Back to Library</RouteLink>}
      {!route.status && <RouteLink className="link-action" to={{ name: "library", status: "watching" }}>Continue watching</RouteLink>}
      {!isDemo && <button type="button" className="link-action" onClick={openLibraryImport}>Import library</button>}
    </div>
  </section>;
}
