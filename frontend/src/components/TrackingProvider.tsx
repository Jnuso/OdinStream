import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAppContext } from "../AppContext";
import { api, ApiError } from "../data/api";
import { navigateRoute } from "../data/navigation";
import { usePage } from "../data/usePage";
import { patchWatch, postEpisodeBatch, postWatch, removeWatch, titleKey, type LibraryItem } from "../data/tracking";
import type { TitleSummary } from "../data/social";
import { TrackingContext, type TrackingActions, type TrackingDialog } from "./TrackingContext";
import TrackingDialogs from "./TrackingDialogs";

type Notice = { text: string; error?: boolean; retry?: () => void };

export default function TrackingProvider({ children, active, hydrate }: { children: ReactNode; active: boolean; hydrate?: boolean }) {
  const { token, caches } = useAppContext();
  const cache = caches.tracking;
  const [dialog, setDialog] = useState<TrackingDialog | null>(null);
  const index = usePage(active || dialog ? cache?.index : undefined, caches.statsVersion + caches.favoriteVersion);
  const [details, setDetails] = useState(new Map<string, Partial<LibraryItem>>());
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(new Set<string>());
  const locks = useRef(new Set<string>());
  const mounted = useRef(true);
  const reasons = useRef(new Map<string, string>());
  const attempted = useRef(new Map<string, number>());
  const [round, setRound] = useState(0);
  const current = useRef(0);
  const items = useMemo(() => (index.data ?? []).map(row => {
    const extra = row.needs_metadata && details.get(titleKey(row));
    return extra ? { ...row, ...extra, needs_metadata: false } : row;
  }), [index.data, details]);
  const byKey = useMemo(() => new Map(items.map(row => [titleKey(row), row])), [items]);

  useLayoutEffect(() => {
    mounted.current = true;
    function leave() { current.current++; setDialog(null); setNotice(undefined); }
    window.addEventListener("hashchange", leave);
    return () => { mounted.current = false; window.removeEventListener("hashchange", leave); };
  }, []);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(undefined), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!token || !cache || !active || dialog) return;
    // Only the most recent entries can appear on Home. Defer the rest until
    // the viewer visits Library or Statistics, yielding to interactive work.
    const candidates = hydrate ? items : items.slice(0, 16);
    const batch = candidates.filter(row => row.needs_metadata && !attempted.current.has(titleKey(row))).slice(0, 8);
    if (!batch.length && hydrate) batch.push(...candidates.filter(row =>
      row.needs_metadata && attempted.current.get(titleKey(row)) === 1).slice(0, 8));
    if (!batch.length) return;
    // Older imports have IDs but no title metadata. Fill them a batch at a time
    // after paint. New plays already include a verified catalog snapshot.
    const timer = window.setTimeout(async () => {
      if (document.hidden || !navigator.onLine) return;
      batch.forEach(row => {
        const key = titleKey(row);
        attempted.current.set(key, (attempted.current.get(key) ?? 0) + 1);
      });
      try {
        const response = await api<{ items: TitleSummary[] }>("/api/me/collection/metadata", token, {
          method: "PUT", body: JSON.stringify({ items: batch.map(({ id, media_type }) => ({ id, media_type })) }),
        });
        if (!mounted.current) return;
        setDetails(previous => {
          const next = new Map(previous);
          for (const row of response.items) next.set(titleKey(row), row);
          return next;
        });
        if (response.items.length) {
          cache.invalidateMetadata();
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 429) return;
        if (mounted.current) setRound(n => n + 1);
      }
    }, round ? 10_000 : batch.some(row => attempted.current.has(titleKey(row))) ? 5000 : details.size ? 1800 : 600);
    function resume() { if (!document.hidden && navigator.onLine) setRound(n => n + 1); }
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [token, items, cache, active, hydrate, dialog, round, details.size]);

  function open(value: TrackingDialog | null) {
    current.current++;
    setNotice(undefined);
    if (value?.title.why) reasons.current.set(titleKey(value.title), value.title.why);
    setDialog(value);
  }

  function requireViewer() {
    if (token) return true;
    open(null);
    navigateRoute({ name: "account" });
    return false;
  }

  function change<T>(title: TitleSummary, operation: (auth: string) => Promise<T>, success: (result: T) => void,
    kind: "activity" | "favorite" | "queue" | "rating" = "activity") {
    const key = titleKey(title);
    if (!requireViewer() || locks.current.has(key)) return;
    const attempt = current.current;
    locks.current.add(key);
    setBusy(new Set(locks.current));
    setNotice(undefined);
    void operation(token!).then(result => {
      if (!mounted.current) return;
      if (attempt === current.current) success(result);
      return caches.refreshTitle(title, kind);
    }, error => {
      if (!mounted.current || attempt !== current.current) return;
      setNotice({ text: error instanceof ApiError ? error.message : "Couldn’t save your changes.", error: true,
        retry: () => change(title, operation, success, kind) });
    }).finally(() => {
      locks.current.delete(key);
      if (mounted.current) setBusy(new Set(locks.current));
    });
  }

  const actions: TrackingActions = {
    items, item: title => byKey.get(titleKey(title)), pending: title => busy.has(titleKey(title)),
    loading: index.loading, error: index.error, retry: index.retry,
    open, preview: title => open({ view: "preview", title }), more: title => open({ view: "actions", title }),
    edit: (title, play) => open({ view: "edit", title, play }),
    why: title => reasons.current.get(titleKey(title)),
    queue(title) {
      const remove = !!actions.item(title)?.queued_at;
      change(title, auth => api(`/api/me/watchlist/${title.media_type}/${title.id}`, auth,
        { method: remove ? "DELETE" : "PUT" }), () => {
        if (dialog?.view === "actions") open(null);
        setNotice({ text: remove ? "Removed from Watchlist" : "Added to Watchlist" });
      }, "queue");
    },
    favorite(title) {
      const remove = !!actions.item(title)?.favorite_at;
      change(title, auth => api(`/api/me/favorite-titles/${title.media_type}/${title.id}`, auth,
        { method: remove ? "DELETE" : "PUT" }), () => {
        if (dialog?.view === "actions") open(null);
        setNotice({ text: remove ? "Removed from Favorites" : "Added to Favorites" });
      }, "favorite");
    },
    hide(title) {
      const id = actions.item(title)?.entry_id;
      if (!id) return;
      change(title, auth => api(`/api/me/saved-titles/${id}`, auth, {
        method: "PATCH", body: JSON.stringify({ status: "paused" }),
      }), () => {
        open(null);
        setNotice({ text: "Removed from Continue watching. Your history is saved." });
      }, "queue");
    },
    log(title, episode) {
      if (!requireViewer()) return;
      if (title.media_type === "tv" && !episode) { open({ view: "episodes", title }); return; }
      const id = crypto.randomUUID();
      change(title, auth => postWatch(auth, title, id, episode), play => open({ view: "saved", play, title }));
    },
    logBatch(title, batch, undo = false) {
      change(title, auth => postEpisodeBatch(auth, batch, undo), () => {
        if (!undo) return open({ view: "batch", title, batch });
        open(null);
        setNotice({ text: "Undone. Your earlier watches are unchanged." });
      });
    },
    rate(title, rating) {
      if (!requireViewer()) return;
      const entry = actions.item(title);
      const finished = () => {
        open(null);
        setNotice({ text: rating == null ? "Rating removed" : "Private rating saved" });
      };
      if (title.media_type === "tv") {
        change(title, auth => api<void>(`/api/me/show-ratings/${title.id}`, auth, rating == null
          ? { method: "DELETE" } : { method: "PUT", body: JSON.stringify({ rating }) }), finished, "rating");
      } else if (entry?.rating_id || entry?.last_id) {
        const id = entry.rating_id || entry.last_id!;
        change(title, auth => patchWatch(auth, id, { rating }), finished);
      } else if (rating != null && !index.loading && !index.error) {
        const id = crypto.randomUUID();
        change(title, auth => postWatch(auth, title, id, undefined, { rating, watched_at: null }),
          play => open({ view: "saved", play, title }));
      }
    },
    save(title, play, changes) {
      change(title, auth => patchWatch(auth, play.id, changes), () => {
        open(null);
        setNotice({ text: "Private watch details saved" });
      });
    },
    remove(title, play, undo) {
      change(title, auth => removeWatch(auth, play.id, undo), () => {
        open(null);
        setNotice({ text: undo ? "Watch undone" : "Watch removed" });
      });
    },
  };

  const feedback = notice && <div className={dialog ? "tracking-feedback" : "tracking-toast"}
    role={notice.error ? "alert" : "status"}>
    <span>{notice.text}</span>
    {notice.retry && <button className="link-action" onClick={notice.retry}>Retry</button>}
    {notice.error && <button aria-label="Dismiss message" onClick={() => setNotice(undefined)}>×</button>}
  </div>;
  return <TrackingContext value={actions}>
    {children}
    {dialog ? <TrackingDialogs key={`${dialog.view}-${titleKey(dialog.title)}`} dialog={dialog} feedback={feedback} /> : feedback}
  </TrackingContext>;
}
