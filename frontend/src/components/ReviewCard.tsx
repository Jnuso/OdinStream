import RouteLink from "./RouteLink";
import { useEffect, useRef, useState } from "react";
import { avatarColor, episodeLabel, fetchProfilePicture, formatYear, initials, type Review } from "../data/social";
import { cachedCatalog } from "../data/catalogCache";
import { api } from "../data/api";
import Modal from "./Modal";
import Poster from "./Poster";
import reviewAvatar from "../assets/review-avatar.svg";

export default function ReviewCard({
  post,
  isOwn,
  onEdit,
  onDelete,
  onUpvote,
  showProfileLink = true,
  compact = false,
  token,
}: {
  post: Review;
  isOwn: boolean;
  onEdit: (post: Review) => void;
  onDelete: (post: Review) => void;
  onUpvote?: (postId: string, upvoted: boolean) => Promise<void>;
  showProfileLink?: boolean;
  compact?: boolean;
  token?: string | null;
}) {
  const profileRoute = { name: "profile", id: isOwn ? "me" : post.author.id, section: "overview" } as const;
  const year = formatYear(post.release_date);
  const episode = post.episode ? episodeLabel(post.episode) : null;
  const reviewLabel = `${post.author.display_name} on ${post.title_name}${episode ? ` · ${episode}` : ""}`;
  const catalogPath = `/api/catalog/${post.media_type}/${post.tmdb_id}`;
  const [catalogPoster, setCatalogPoster] = useState<{ path: string; posterPath: string } | null>(null);
  const { id: authorId, has_picture: hasPicture } = post.author;
  const [authorPicture, setAuthorPicture] = useState<{ authorId: string; token: string; url: string } | null>(null);
  const pictureUrl = hasPicture && authorPicture?.authorId === authorId && authorPicture.token === token
    ? authorPicture.url : undefined;
  const [revealed, setRevealed] = useState(isOwn);
  const reviewText = useRef<HTMLParagraphElement>(null);
  const revealTrigger = useRef<HTMLButtonElement | null>(null);
  const [reportState, setReportState] = useState<"idle" | "saving" | "sent" | "error">("idle");
  const [confirmReport, setConfirmReport] = useState(false);
  const cancelReport = useRef<HTMLButtonElement>(null);
  const reportPending = useRef(false);
  const [voteState, setVoteState] = useState<"idle" | "saving" | "error">("idle");
  const votePending = useRef(false);
  const posterPath = post.poster_path || (catalogPoster?.path === catalogPath ? catalogPoster.posterPath : null);

  useEffect(() => {
    const trigger = revealTrigger.current;
    if (revealed && trigger) {
      revealTrigger.current = null;
      if (document.activeElement === trigger || document.activeElement === document.body) reviewText.current?.focus();
    }
  }, [revealed]);

  useEffect(() => {
    if (compact || post.poster_path) return;
    let active = true;
    cachedCatalog<{ poster_path: string | null }>(catalogPath)
      .then(title => {
        if (active && title.poster_path) setCatalogPoster({ path: catalogPath, posterPath: title.poster_path });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [catalogPath, compact, post.poster_path]);

  useEffect(() => {
    if (compact || !token || !hasPicture) return;
    let active = true;
    fetchProfilePicture(token, authorId)
      .then(url => { if (active) setAuthorPicture({ authorId, token, url }); })
      .catch(() => {});
    return () => { active = false; };
  }, [authorId, compact, hasPicture, token]);

  const date = new Date(post.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const rating = <span className="stars" aria-label={`${post.rating} out of 5 stars`}>
    <span className="star-glyphs" aria-hidden="true">★★★★★<span style={{ width: `${post.rating / 5 * 100}%` }}>★★★★★</span></span>
    <span className="rating-value">{post.rating.toFixed(1)} / 5</span>
  </span>;
  const hidden = !!post.spoiler && !!post.review && !revealed;
  const review = hidden ? (
    <div className="spoiler-cover">
      <p className="muted review-text">This review contains spoilers.</p>
      <button type="button" className="secondary" onClick={event => {
        revealTrigger.current = document.activeElement === event.currentTarget ? event.currentTarget : null;
        setRevealed(true);
      }}
        aria-label={`Reveal spoiler review by ${post.author.display_name}`}>Reveal spoilers</button>
    </div>
  ) : (
    <>
      {post.spoiler && post.review && <span className="spoiler-badge">Spoilers</span>}
      <p ref={reviewText} tabIndex={post.spoiler ? -1 : undefined}
        className={post.review ? "review-text" : "muted review-text"}>{post.review || "No written review."}</p>
    </>
  );
  const canReport = Boolean(token) && !isOwn;
  async function report() {
    if (!token || !canReport || reportPending.current || reportState === "sent") return;
    reportPending.current = true;
    setReportState("saving");
    try {
      await api(`/api/posts/${post.id}/report`, token, { method: "PUT" });
      setReportState("sent");
    } catch {
      setReportState("error");
    } finally {
      reportPending.current = false;
    }
  }
  const reportAction = canReport && <div className="post-report">
    <button type="button" className="text-button" aria-disabled={reportState === "saving" || reportState === "sent"}
      onClick={() => {
        if (reportState === "idle" || reportState === "error") setConfirmReport(true);
      }}>
      {reportState === "sent" ? "Report sent" : reportState === "saving" ? "Sending report…"
        : reportState === "error" ? "Retry report" : "Report review"}
    </button>
    {confirmReport && <Modal label="Report review" initialFocus={cancelReport} onClose={() => setConfirmReport(false)}>
      <h2>Report this review?</h2>
      <p>Send a report about the review of {post.title_name} by {post.author.display_name} to the moderation team?</p>
      <div className="confirmation-actions">
        <button ref={cancelReport} type="button" className="secondary" onClick={() => setConfirmReport(false)}>Cancel</button>
        <button type="button" className="primary" onClick={() => { setConfirmReport(false); void report(); }}>Send report</button>
      </div>
    </Modal>}
    <span className="sr-only" role="status">{reportState === "sent" ? "Report sent" : ""}</span>
    {reportState === "error" && <span className="form-error" role="alert">Couldn’t send the report. Please try again.</span>}
  </div>;

  async function toggleUpvote() {
    if (!onUpvote || votePending.current) return;
    votePending.current = true;
    setVoteState("saving");
    try {
      await onUpvote(post.id, !post.viewer_upvoted);
      setVoteState("idle");
    } catch {
      setVoteState("error");
    } finally {
      votePending.current = false;
    }
  }

  const upvoteCount = post.upvote_count ?? 0;
  const upvoteAction = onUpvote && <div className="post-upvote">
    <button type="button" className="upvote-button" aria-label="Upvote"
      aria-pressed={Boolean(post.viewer_upvoted)} aria-disabled={voteState === "saving"}
      onClick={() => void toggleUpvote()}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18"
        fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        <path d="M12 3 3 12h5.5v6a3.5 3.5 0 0 0 7 0v-6H21L12 3Z" />
      </svg>
      <span aria-hidden="true">{upvoteCount}</span>
    </button>
    <span className="sr-only" role="status">{upvoteCount} {upvoteCount === 1 ? "upvote" : "upvotes"}</span>
    {voteState === "error" && <p className="form-error" role="alert">Couldn’t update your upvote. Please try again.</p>}
  </div>;

  if (compact) return (
    <article className="compact-review" aria-label={reviewLabel}>
      <img src={reviewAvatar} width="36" height="36" alt="" />
      <div>
        <div className="compact-review-meta">
          <RouteLink to={profileRoute}>{post.author.display_name}</RouteLink>
          <time dateTime={post.created_at}>{date}</time>
        </div>
        {rating}
        {review}
        {reportAction}
      </div>
    </article>
  );

  return (
    <article className="post-card" aria-label={reviewLabel}>
      <div className="post-author">
        <RouteLink className="author-link" to={profileRoute}>
          <span className={`avatar ${avatarColor(authorId)}`} aria-hidden="true">
            {pictureUrl ? <img src={pictureUrl} alt="" onError={() => setAuthorPicture(null)} />
              : initials(post.author.display_name)}
          </span>
          <span>
            <strong>{post.author.display_name}</strong>
            <small>@{post.author.handle}</small>
          </span>
        </RouteLink>
        <time dateTime={post.created_at}>
          {date}
        </time>
      </div>
      <div className="post-content">
        <RouteLink
          className="poster-button"
          aria-label={`Open ${post.title_name} details`}
          to={{ name: "title", mediaType: post.media_type, id: post.tmdb_id }}
        >
          <Poster name={post.title_name} posterPath={posterPath} size="w185" />
        </RouteLink>
        <div className="post-review">
          <span className="eyebrow">
            {post.media_type === "tv" ? "TV show" : "Movie"}
            {year ? ` · ${year}` : ""}
          </span>
          <RouteLink className="title-link" to={{ name: "title", mediaType: post.media_type, id: post.tmdb_id }}>
            {post.title_name} <span>↗</span>
          </RouteLink>
          {episode && <p className="muted">{episode}</p>}
          {rating}
          {review}
          {upvoteAction}
        </div>
      </div>
      {(isOwn || showProfileLink || canReport) && <div className="post-footer">
        {isOwn ? (
          <details className="review-actions">
            <summary>Review actions</summary>
            <button onClick={event => {
              const menu = event.currentTarget.closest("details");
              if (menu) { menu.open = false; menu.querySelector("summary")?.focus(); }
              onEdit(post);
            }}>Edit review</button>
            <button onClick={() => onDelete(post)}>Delete</button>
          </details>
        ) : showProfileLink && (
          <RouteLink to={profileRoute}>
            View profile <span>→</span>
          </RouteLink>
        )}
        {reportAction}
      </div>}
    </article>
  );
}
