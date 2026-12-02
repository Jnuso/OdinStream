import { useState } from "react";
import { removePost, type Review } from "../data/social";
import Modal from "./Modal";
import ReviewCard from "./ReviewCard";

export default function ReviewList({
  token,
  posts,
  viewerId,
  empty,

  onEdit,
  onDeleted,
  showProfileLink = true,
}: {
  token: string;
  posts: Review[];
  viewerId: string | null;
  empty: React.ReactNode;
  onEdit: (post: Review) => void;
  onDeleted: () => void;
  showProfileLink?: boolean;
}) {
  const [deleting, setDeleting] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    setError("");
    try {
      await removePost(token, deleting.id);
      setDeleting(null);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The review could not be deleted.");
    } finally {
      setBusy(false);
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
            onDelete={setDeleting}
          />
        ))}
      </div>
      {deleting && (
        <Modal label="Delete review" onClose={() => setDeleting(null)}>
          <h2>Delete this review?</h2>
          <p className="muted">
            Your review for {deleting.title_name} will be removed from your profile and the
            feeds.
          </p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="confirmation-actions">
            <button className="secondary" onClick={() => setDeleting(null)} disabled={busy}>
              Keep review
            </button>
            <button className="primary" onClick={confirmDelete} disabled={busy}>
              {busy ? "Deleting…" : "Delete review"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
