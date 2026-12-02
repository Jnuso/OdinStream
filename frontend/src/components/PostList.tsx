import { useEffect, useRef, useState } from "react";
import { removePost, type Post } from "../data/social";
import Modal from "./Modal";
import PostCard from "./PostCard";

type PostListProps = {
  token: string;
  posts: Post[];
  viewerId: string | null;
  empty: React.ReactNode;
  onOpenProfile: (id: string) => void;
  onOpenTitle: (mediaType: Post["media_type"], tmdbId: number) => void;
  onEdit: (post: Post) => void;
  onDeleted: () => void;
  showProfileLink?: boolean;
};

export default function PostList(props: PostListProps) {
  return <ViewerPosts key={props.viewerId} {...props} />;
}

function ViewerPosts({
  token,
  posts,
  viewerId,
  empty,
  onOpenProfile,
  onOpenTitle,
  onEdit,
  onDeleted,
  showProfileLink = true,
}: PostListProps) {
  const [deleting, setDeleting] = useState<Post | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const lifecycle = useRef(0);

  useEffect(() => {
    lifecycle.current += 1;
    return () => { lifecycle.current += 1; };
  }, []);

  async function confirmDelete() {
    if (!deleting || pending.current) return;
    const started = lifecycle.current;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await removePost(token, deleting.id);
      if (started !== lifecycle.current) return;
      setDeleting(null);
      onDeleted();
    } catch (err) {
      if (started === lifecycle.current) setError(err instanceof Error ? err.message : "The post could not be deleted.");
    } finally {
      if (started === lifecycle.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  if (!posts.length) return <>{empty}</>;

  return (
    <>
      <div className="post-list">
        {posts.map((post) => (
          <PostCard
            key={post.id}
            post={post}
            token={token}
            isOwn={post.author.id === viewerId}
            showProfileLink={showProfileLink}
            onOpenProfile={onOpenProfile}
            onOpenTitle={onOpenTitle}
            onEdit={onEdit}
            onDelete={post => { setError(""); setDeleting(post); }}
          />
        ))}
      </div>
      {deleting && (
        <Modal label="Delete post" onClose={() => setDeleting(null)} closeDisabled={busy}>
          <h2>Delete this post?</h2>
          <p className="muted">
            Your rating and review for {deleting.title_name} will be removed from your profile and the
            feeds.
          </p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="confirmation-actions">
            <button className="secondary" onClick={() => setDeleting(null)} disabled={busy}>
              Keep post
            </button>
            <button className="primary" onClick={confirmDelete} aria-disabled={busy}>
              {busy ? "Deleting…" : "Delete post"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
