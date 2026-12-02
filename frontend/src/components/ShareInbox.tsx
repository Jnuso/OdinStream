import RouteLink from "./RouteLink";
import { useCallback, useEffect, useRef, useState } from "react";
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

export function UnseenShareBadge({ count }: { count: number }) {
  return count > 0 ? <span className="unseen-share-badge" role="img" aria-label={`${count} unseen title ${count === 1 ? "share" : "shares"}`}>
    {count > 99 ? "99+" : count}
  </span> : null;
}

export function InboxTeaser({ items, token, onSharesChanged }: Pick<ShareActions, "token" | "onSharesChanged"> & { items: TitleShare[] }) {
  if (!items.length) return null;
  return <section className="sent-to-you" aria-labelledby="sent-to-you-heading">
    <div className="home-section-heading">
      <h2 id="sent-to-you-heading">Inbox</h2>
      <RouteLink className="text-button" to={{ name: "activity", tab: "inbox" }}>Open inbox</RouteLink>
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

export default function ShareInbox(actions: ShareActions) {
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
      setItems(previous => cursor && previous ? [...previous, ...page.items] : page.items);
      setNext(page.next_cursor);
      setError("");
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Couldn’t load your inbox.");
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

  return <section className="share-inbox" aria-label="Shared titles" aria-busy={loading}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!items && !error && <Skeleton label="Loading your inbox…" variant="rows" />}
    {items && (items.length > 0 ? <ul className="title-share-list">
      {items.map(item => <ShareCard key={item.id} item={item} {...actions} onItemChanged={dismissed => updateItem(item.id, dismissed)} />)}
    </ul> : <p className="empty">{next ? "More shares are available." : "Your Inbox is empty."}</p>)}
    {(next || error) && <button className="secondary" disabled={loading} onClick={() => {
      if (!controller.current) return;
      setLoading(true);
      setError("");
      void load(next, controller.current.signal);
    }}>{error ? "Retry" : "Load more shares"}</button>}
  </section>;
}

function ShareCard({ item, token, onSharesChanged, onSaved, onItemChanged }: ShareActions & {
  item: TitleShare; onItemChanged?: (dismissed: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");

  function changed(removed: boolean) {
    if (onItemChanged) onItemChanged(removed);
    else onSharesChanged();
  }

  async function open() {
    if (seen || item.seen_at) return;
    setBusy(true);
    setError("");
    try {
      await markShareSeen(token, item.id);
      setSeen(true);
      changed(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setDismissed(true);
        changed(true);
      } else setError(err instanceof Error ? err.message : "Couldn’t mark this share as seen.");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      await api("/api/me/saved-titles", token, { method: "POST", body: JSON.stringify({
        media_type: item.media_type, tmdb_id: item.tmdb_id, status: "watchlist",
      }) });
      onSaved();
      setSaved("Added to your watchlist.");
    } catch (err) {
      if (err instanceof ApiError && err.code === "duplicate_title") setSaved("Already in your library.");
      else setError(err instanceof Error ? err.message : "Couldn’t save this title.");
    } finally {
      setBusy(false);
    }
  }

  async function dismiss() {
    setBusy(true);
    setError("");
    try {
      await dismissShare(token, item.id);
      setDismissed(true);
      changed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t dismiss this share.");
    } finally {
      setBusy(false);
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
        <RouteLink className="secondary" aria-label={`Open ${item.title_name}`}
          to={{ name: "title", mediaType: item.media_type, id: item.tmdb_id }}
          onClick={event => {
            if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !busy) void open();
          }}>Open</RouteLink>
        <button className="secondary" aria-label={`Add ${item.title_name} to watchlist`} disabled={busy || Boolean(saved)}
          onClick={() => void save()}>Add to watchlist</button>
        <button className="text-button" aria-label={`Dismiss ${item.title_name}`} disabled={busy} onClick={() => void dismiss()}>Dismiss</button>
      </div>
      {saved && <p role="status">{saved}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  </li>;
}
