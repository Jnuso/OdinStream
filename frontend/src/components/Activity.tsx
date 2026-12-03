import Tabs from "./Tabs";
import { UnseenShareBadge } from "./ShareInbox";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fetchFeed, setPostUpvote, type Review } from "../data/social";
import ReviewList from "./ReviewList";
import Skeleton from "./Skeleton";
import type { createPageCache } from "../data/pageCache";

export default function Activity({
  token,
  viewerId,
  scope,
  onScope,

  onEdit,
  onPostDeleted,
  onUpvotePersisted,
  people,
  reloadKey,
  cache,
  inbox,
}: {
  token: string;
  viewerId: string;
  scope: "public" | "following";
  onScope: (scope: "public" | "following") => void;
  onEdit: (post: Review) => void;
  onPostDeleted?: () => void;
  onUpvotePersisted?: () => void;
  people?: React.ReactNode;
  reloadKey: number;
  cache?: ReturnType<typeof createPageCache<Awaited<ReturnType<typeof fetchFeed>>>>;
  inbox?: { active: boolean; count?: number; onOpen: () => void; content: React.ReactNode };
}) {
  const [loaded, setLoaded] = useState<{ token: string; viewerId: string; scope: "public" | "following"; requestKey: string; items: Review[]; next_offset: number | null } | null>(() => {
    const page = cache?.peek();
    return page ? { ...page, token, viewerId, scope, requestKey: "" } : null;
  });
  const generation = useRef(0);
  const activeFeed = useRef({ viewerId, cache });
  const completedVotes = useRef(new Map<string, { version: number; vote: { upvote_count: number; viewer_upvoted: boolean } }>());
  const voteVersion = useRef(0);
  useLayoutEffect(() => {
    if (activeFeed.current.viewerId !== viewerId) completedVotes.current.clear();
    activeFeed.current = { viewerId, cache };
  }, [viewerId, cache]);
  const [loadingMore, setLoadingMore] = useState(false);
  const morePending = useRef(false);
  const [moreError, setMoreError] = useState("");
  const [pageMessage, setPageMessage] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const requestKey = JSON.stringify([token, viewerId, scope, attempt, reloadKey]);
  const visible = loaded?.token === token && loaded.viewerId === viewerId ? loaded : null;
  const posts = visible?.items ?? null;
  const nextOffset = visible?.next_offset ?? null;
  const pending = visible?.requestKey !== requestKey;
  const displayedScope = visible?.scope ?? scope;
  const inboxOpen = Boolean(inbox?.active);

  useEffect(() => {
    if (inboxOpen) return;
    let active = true;
    generation.current += 1;
    morePending.current = false;
    setLoadingMore(false);
    setMoreError("");
    setPageMessage("");
    setError("");
    const startedVotes = voteVersion.current;
    (cache?.load() ?? fetchFeed(token, scope))
      .then((page) => {
        if (!active) return;
        const items = page.items.map(post => {
          const completed = completedVotes.current.get(post.id);
          return completed && completed.version > startedVotes ? { ...post, ...completed.vote } : post;
        });
        setLoaded({ ...page, items, token, viewerId, scope, requestKey });
      })
      .catch((err) => active && setError(err instanceof Error ? err.message : "Activity could not be loaded."));
    return () => {
      active = false;
      generation.current += 1;
    };
  }, [cache, token, viewerId, scope, requestKey, inboxOpen]);

  async function loadMore() {
    if (nextOffset === null || pending || morePending.current) return;
    const started = generation.current;
    morePending.current = true;
    setLoadingMore(true);
    setMoreError("");
    try {
      const page = await fetchFeed(token, scope, nextOffset);
      if (started !== generation.current) return;
      setLoaded(previous => {
        if (previous?.requestKey !== requestKey) return previous;
        const known = new Set(previous.items.map(post => post.id));
        return { ...previous, items: [...previous.items, ...page.items.filter(post => !known.has(post.id))], next_offset: page.next_offset };
      });
      setPageMessage(page.next_offset === null ? "All reviews loaded." : "More reviews loaded.");
    } catch (err) { if (started === generation.current) setMoreError(err instanceof Error ? err.message : "Could not load more reviews."); }
    finally {
      if (started === generation.current) {
        morePending.current = false;
        setLoadingMore(false);
      }
    }
  }

  return (
    <>
      <Tabs<"following" | "public" | "inbox"> className="feed-tabs" label="Activity views"
        active={inboxOpen ? "inbox" : displayedScope}
        onChange={id => id === "inbox" ? inbox?.onOpen() : onScope(id)}
        options={[
          { id: "following", label: "Following" },
          { id: "public", label: "Everyone" },
          ...(inbox ? [{ id: "inbox" as const, label: <>Inbox <UnseenShareBadge count={inbox.count ?? 0} /></> }] : []),
        ]} />
      {inboxOpen ? inbox?.content : <>
      {people && <details className="find-people-panel" open={displayedScope === "following" && posts?.length === 0}>
        <summary>Find people to follow</summary>
        {people}
      </details>}
      <div aria-busy={pending && !error} aria-label="Activity reviews">
      {error ? (
        <section className="empty">
          <h2>Activity is unavailable.</h2>
          <p>{error}</p>
          <button className="primary" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </section>
      ) : posts === null ? (
        <Skeleton label="Loading activity…" variant="posts" />
      ) : (
        <ReviewList
          token={token}
          posts={posts}
          viewerId={viewerId}

          onEdit={onEdit}
          onUpvote={displayedScope === "public" ? async (postId, upvoted) => {
            const vote = await setPostUpvote(token, postId, upvoted);
            cache?.invalidate();
            onUpvotePersisted?.();
            if (activeFeed.current.viewerId !== viewerId) return;
            activeFeed.current.cache?.invalidate();
            completedVotes.current.set(postId, { version: ++voteVersion.current, vote });
            setLoaded(previous => {
              if (!previous || previous.viewerId !== viewerId) return previous;
              return { ...previous, items: previous.items.map(post => post.id === postId ? { ...post, ...vote } : post) };
            });
          } : undefined}
          onPersisted={() => {
            cache?.invalidate();
            onPostDeleted?.();
          }}
          onDeleted={() => setAttempt(value => value + 1)}
          empty={
            <section className="empty">
              <h2>{displayedScope === "following" ? "Nothing from people you follow yet." : "No reviews yet."}</h2>
              <p>Follow people or write a review to get started.</p>
            </section>
          }
        />
      )}
      {moreError && <p className="form-error" role="alert">{moreError}</p>}
      <span className="sr-only" role="status">{pageMessage}</span>
      {posts && (nextOffset !== null || pageMessage) && <button type="button" className="secondary"
        aria-disabled={loadingMore || pending || nextOffset === null} onClick={() => void loadMore()}>
        {loadingMore ? "Loading reviews…" : nextOffset === null ? "All reviews loaded" : moreError ? "Retry loading reviews" : "Load more reviews"}
      </button>}
      </div>
      </>}
    </>
  );
}
