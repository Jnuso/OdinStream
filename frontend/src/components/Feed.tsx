import { useEffect, useRef, useState } from "react";
import { fetchFeed, type Post } from "../data/social";
import PostList from "./PostList";
import Skeleton from "./Skeleton";
import type { createPageCache } from "../data/pageCache";

export default function Feed({
  token,
  viewerId,
  scope,
  onScope,
  onOpenProfile,
  onOpenTitle,
  onEdit,
  onPostDeleted,
  people,
  reloadKey,
  cache,
  inbox,
}: {
  token: string;
  viewerId: string;
  scope: "public" | "following";
  onScope: (scope: "public" | "following") => void;
  onOpenProfile: (id: string) => void;
  onOpenTitle: (mediaType: Post["media_type"], tmdbId: number) => void;
  onEdit: (post: Post) => void;
  onPostDeleted?: () => void;
  people?: React.ReactNode;
  reloadKey: number;
  cache?: ReturnType<typeof createPageCache<Awaited<ReturnType<typeof fetchFeed>>>>;
  inbox?: { active: boolean; onOpen: () => void; content: React.ReactNode };
}) {
  const [loaded, setLoaded] = useState<{ token: string; viewerId: string; scope: "public" | "following"; requestKey: string; items: Post[]; next_offset: number | null } | null>(() => {
    const page = cache?.peek();
    return page ? { ...page, token, viewerId, scope, requestKey: "" } : null;
  });
  const generation = useRef(0);
  const [loadingMore, setLoadingMore] = useState(false);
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
    setLoadingMore(false);
    setError("");
    (cache?.load() ?? fetchFeed(token, scope))
      .then((page) => { if (active) setLoaded({ ...page, token, viewerId, scope, requestKey }); })
      .catch((err) => active && setError(err instanceof Error ? err.message : "The feed could not be loaded."));
    return () => {
      active = false;
      generation.current += 1;
    };
  }, [cache, token, viewerId, scope, requestKey, inboxOpen]);

  async function loadMore() {
    if (nextOffset === null || pending || loadingMore) return;
    const started = generation.current;
    setLoadingMore(true);
    try {
      const page = await fetchFeed(token, scope, nextOffset);
      if (started !== generation.current) return;
      setLoaded(previous => previous?.requestKey === requestKey ? { ...previous, items: [...previous.items, ...page.items], next_offset: page.next_offset } : previous);
    } catch (err) { if (started === generation.current) setError(err instanceof Error ? err.message : "Could not load more posts."); }
    finally { if (started === generation.current) setLoadingMore(false); }
  }

  return (
    <>
      <div className="feed-tabs" role="group" aria-label="Activity views">
        <button
          aria-pressed={!inboxOpen && displayedScope === "following"}
          className={!inboxOpen && displayedScope === "following" ? "active" : ""}
          onClick={() => onScope("following")}
        >
          Following
        </button>
        <button
          aria-pressed={!inboxOpen && displayedScope === "public"}
          className={!inboxOpen && displayedScope === "public" ? "active" : ""}
          onClick={() => onScope("public")}
        >
          Everyone
        </button>
        {inbox && <button aria-pressed={inboxOpen} className={inboxOpen ? "active" : ""} onClick={inbox.onOpen}>Inbox</button>}
      </div>
      {inboxOpen ? inbox?.content : <>
      {people}
      <div aria-busy={pending && !error} aria-label="Feed posts">
      {error ? (
        <section className="empty">
          <h2>The feed is unavailable.</h2>
          <p>{error}</p>
          <button className="primary" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </section>
      ) : posts === null ? (
        <Skeleton label="Loading the feed…" variant="posts" />
      ) : (
        <PostList
          token={token}
          posts={posts}
          viewerId={viewerId}
          onOpenProfile={onOpenProfile}
          onOpenTitle={onOpenTitle}
          onEdit={onEdit}
          onDeleted={() => {
            cache?.invalidate();
            setAttempt(value => value + 1);
            onPostDeleted?.();
          }}
          empty={
            <section className="empty">
              <h2>{displayedScope === "following" ? "Nothing from people you follow yet." : "No ratings yet."}</h2>
              <p>Follow people or rate a title to get started.</p>
            </section>
          }
        />
      )}
      {posts && nextOffset !== null && <button className="secondary" disabled={loadingMore || pending} onClick={() => void loadMore()}>Load more posts</button>}
      </div>
      </>}
    </>
  );
}
