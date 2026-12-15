import RouteLink from "./RouteLink";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { api, ApiError } from "../data/api";
import { formatYear } from "../data/social";
import { dismissShare, fetchShares, markShareSeen, type InboxCursor, type TitleShare } from "../data/titleShares";
import Poster from "./Poster";
import Skeleton from "./Skeleton";
import "./TitleShares.css";

type ShareActions = {
  token: string;
  onSharesChanged: () => void;
  onSaved: () => void;
};

export function InboxTeaser({ items, token, onSharesChanged }: Pick<ShareActions, "token" | "onSharesChanged"> & { items: TitleShare[] }) {
  if (!items.length) return null;
  return <section className="sent-to-you" aria-labelledby="sent-to-you-heading">
    <div className="home-section-heading">
      <h2 id="sent-to-you-heading">From friends</h2>
      <RouteLink className="text-button" to={{ name: "community", tab: "messages" }}>Open Messages</RouteLink>
    </div>
    <ul className="title-share-list title-share-row">{items.map(item => <li key={item.id}>
      <RouteLink className="title-share-card" to={{ name: "title", mediaType: item.media_type, id: item.tmdb_id }}
        onClick={event => {
          if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
            void markShareSeen(token, item.id).then(onSharesChanged).catch(() => {});
          }
        }}>
        <Poster name={item.title_name} posterPath={item.poster_path} size="w185" />
        <div className="title-share-copy"><strong>{item.title_name}</strong><p className="muted">From {item.sender_name}</p></div>
      </RouteLink>
    </li>)}</ul>
  </section>;
}

export default function ShareInbox({ embedded = false, ...actions }: ShareActions & { embedded?: boolean }) {
  const inbox = useRef<HTMLElement>(null);
  const [hadItems, setHadItems] = useState(false);
  const { token, onSharesChanged } = actions;
  const [items, setItems] = useState<TitleShare[] | null>(null);
  const [next, setNext] = useState<InboxCursor | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async (cursor: InboxCursor | null, signal: AbortSignal) => {
    try {
      const page = await fetchShares(token, false, cursor, signal);
      if (signal.aborted) return;
      if (cursor && page.next_cursor?.before === cursor.before && page.next_cursor.before_id === cursor.before_id) {
        throw new Error("Couldn’t load older shares.");
      }
      if (page.items.length) setHadItems(true);
      setItems(previous => {
        if (!cursor || !previous) return page.items;
        const shares = new Map(previous.map(item => [item.id, item]));
        for (const item of page.items) {
          if (!shares.has(item.id)) shares.set(item.id, item);
        }
        return [...shares.values()];
      });
      setNext(page.next_cursor);
      setError("");
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Couldn’t load shared titles.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    queueMicrotask(() => { if (!request.signal.aborted) void load(null, request.signal); });
    return () => request.abort();
  }, [load]);

  function updateItem(id: string, dismissed: boolean) {
    setItems(previous => previous?.flatMap(item => item.id !== id ? [item]
      : dismissed ? [] : [{ ...item, seen_at: item.seen_at ?? new Date().toISOString() }]) ?? null);
    onSharesChanged();
  }

  if (embedded && !hadItems && !items?.length && !next && !error) return null;
  return <section ref={inbox} tabIndex={-1} className="share-inbox"
    aria-label={embedded ? "Earlier recommendations" : "Shared titles"} aria-busy={loading}>
    {embedded && <h3>Earlier recommendations</h3>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {!items && !error && <Skeleton label="Loading shared titles…" variant="rows" />}
    {items && (items.length > 0 ? <ul className="title-share-list">
      {items.map(item => <ShareCard key={item.id} item={item} {...actions} dismissFocus={inbox} onItemChanged={dismissed => updateItem(item.id, dismissed)} />)}
    </ul> : <p className="empty" role="status">{next ? "More shares are available." : "No titles have been shared with you yet."}</p>)}
    {(next || error) && <button className="secondary" disabled={loading} onClick={() => {
      if (!controller.current) return;
      setLoading(true);
      setError("");
      void load(next, controller.current.signal);
    }}>{error ? "Retry" : "Load more shares"}</button>}
  </section>;
}

function ShareCard({ item, token, onSharesChanged, onSaved, onItemChanged, dismissFocus }: ShareActions & {
  item: TitleShare; onItemChanged?: (dismissed: boolean) => void; dismissFocus?: RefObject<HTMLElement | null>;
}) {
  const mounted = useRef(true);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function changed(removed: boolean) {
    if (onItemChanged) onItemChanged(removed);
    else onSharesChanged();
  }

  async function open() {
    if (pending.current) return;
    if (seen || item.seen_at) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await markShareSeen(token, item.id);
      if (!mounted.current) { onSharesChanged(); return; }
      setSeen(true);
      changed(false);
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof ApiError && err.status === 404) {
        setDismissed(true);
        changed(true);
      } else setError(err instanceof Error ? err.message : "Couldn’t mark this share as seen.");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function save() {
    if (pending.current || saved) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await api("/api/me/saved-titles", token, { method: "POST", body: JSON.stringify({
        media_type: item.media_type, tmdb_id: item.tmdb_id, status: "watchlist",
      }) });
      onSaved();
      if (!mounted.current) return;
      setSaved("Added to your watchlist.");
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof ApiError && err.code === "duplicate_title") setSaved("Already in your library.");
      else setError(err instanceof Error ? err.message : "Couldn’t save this title.");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function dismiss(trigger: HTMLButtonElement) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await dismissShare(token, item.id);
      if (!mounted.current) { onSharesChanged(); return; }
      if (document.activeElement === trigger) dismissFocus?.current?.focus();
      setDismissed(true);
      changed(true);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Couldn’t dismiss this share.");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  if (dismissed) return null;
  const year = formatYear(item.release_date);
  return <li className="title-share-card">
    <Poster name={item.title_name} posterPath={item.poster_path} size="w185" />
    <div className="title-share-copy">
      <h3>{item.title_name}{year && <small className="muted"> {year}</small>}</h3>
      <p className="muted">From {item.sender_name}{!seen && !item.seen_at && <span className="share-unseen"> · New</span>}</p>
      {item.note && <p className="title-share-note">{item.note}</p>}
      <div className="share-buttons">
        <RouteLink className="secondary" aria-label={`Open ${item.title_name}`} aria-disabled={busy}
          to={{ name: "title", mediaType: item.media_type, id: item.tmdb_id }} onClick={event => {
            if (pending.current) { event.preventDefault(); return; }
            if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) void open();
          }}>Open</RouteLink>
        <button className="secondary" aria-label={`Add ${item.title_name} to watchlist`} aria-disabled={busy || Boolean(saved)}
          onClick={() => void save()}>Add to watchlist</button>
        <button className="text-button" aria-label={`Dismiss ${item.title_name}`} aria-disabled={busy} onClick={event => void dismiss(event.currentTarget)}>Dismiss</button>
      </div>
      {saved && <p role="status">{saved}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  </li>;
}
