import { useEffect, useRef, useState } from "react";
import { episodeLabel, removePost, type Review } from "../data/social";
import Modal from "./Modal";
import ReviewCard from "./ReviewCard";

type PostListProps = {
  token: string;
  posts: Review[];
  viewerId: string | null;
  empty: React.ReactNode;
  onEdit: (post: Review) => void;
  onDeleted: () => void;
  onUpvote?: (postId: string, upvoted: boolean) => Promise<void>;
  onPersisted?: () => void;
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
  onEdit,
  onDeleted,
  onUpvote,
  onPersisted,
  showProfileLink = true,
}: PostListProps) {
  const [deleting, setDeleting] = useState<Review | null>(null);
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
      onPersisted?.();
      if (started !== lifecycle.current) return;
      setDeleting(null);
      onDeleted();
    } catch (err) {
      if (started === lifecycle.current) setError(err instanceof Error ? err.message : "The review could not be deleted.");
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
          <ReviewCard
            key={post.id}
            post={post}
            token={token}
            isOwn={post.author.id === viewerId}
            showProfileLink={showProfileLink}

            onEdit={onEdit}
            onUpvote={onUpvote}
            onDelete={post => { setError(""); setDeleting(post); }}
          />
        ))}
      </div>
      {deleting && (
        <Modal label="Delete review" onClose={() => setDeleting(null)} closeDisabled={busy}>
          <h2>Delete this review?</h2>
          <p className="muted">
            Your review for {deleting.title_name}{deleting.episode && ` · ${episodeLabel(deleting.episode)}`} will be removed from your profile and Activity.
          </p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="confirmation-actions">
            <button className="secondary" onClick={() => setDeleting(null)} disabled={busy}>
              Keep review
            </button>
            <button className="primary" onClick={confirmDelete} aria-disabled={busy}>
              {busy ? "Deleting…" : "Delete review"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
