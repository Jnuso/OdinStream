import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api } from "../data/api";
import { editPost, episodeLabel, formatYear, publishPost, type MediaType, type Review, type ReviewEpisode, type TitleSummary } from "../data/social";
import Modal from "./Modal";
import Poster from "./Poster";

type Choice = { media_type: MediaType; id: number; name: string; poster_path: string | null; release_date: string | null };

export default function ReviewComposer({
  token,
  post,
  onClose,
  onSaved,
  initialTitle,
  initialEpisode,
}: {
  token: string;
  post?: Review;
  onClose: () => void;
  onSaved: (message: string) => void;
  initialTitle?: TitleSummary | null;
  initialEpisode?: ReviewEpisode;
}) {
  const episode = post?.episode ?? initialEpisode;
  const label = post
    ? (episode ? "Edit episode review" : "Edit review")
    : (episode ? "Write episode review" : "Write review");
  const [query, setQuery] = useState("");
  const [choosingTitle, setChoosingTitle] = useState(!post && !initialTitle);
  const [results, setResults] = useState<TitleSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [choice, setChoice] = useState<Choice | null>(
    post
      ? {
          media_type: post.media_type,
          id: post.tmdb_id,
          name: post.title_name,
          poster_path: post.poster_path,
          release_date: post.release_date,
        }
      : initialTitle ?? null,
  );
  const [rating, setRating] = useState(post?.rating ?? 0);
  const [review, setReview] = useState(post?.review ?? "");
  const [spoiler, setSpoiler] = useState(post?.spoiler ?? false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const searchPending = useRef(false);
  const mounted = useRef(true);
  const searchInput = useRef<HTMLInputElement>(null);
  const firstRating = useRef<HTMLButtonElement>(null);
  const errorId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim() || busy || searchPending.current) return;
    searchPending.current = true;
    setSearching(true);
    setSearchError("");
    setResults(null);
    try {
      const data = await api<{ items: TitleSummary[] }>(
        `/api/catalog/search?query=${encodeURIComponent(query.trim())}`,
      );
      if (mounted.current) setResults(data.items.slice(0, 8));
    } catch (err) {
      if (mounted.current) setSearchError(err instanceof Error ? err.message : "The search failed.");
    } finally {
      searchPending.current = false;
      if (mounted.current) setSearching(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    if (!choice) {
      setError("Choose a title to publish your review.");
      searchInput.current?.focus();
      return;
    }
    if (!rating) {
      setError("Choose a rating to publish your review.");
      firstRating.current?.focus();
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const values = { rating, review: review.trim() || null, spoiler: spoiler && !!review.trim() };
      if (post) {
        await editPost(token, post.id, values);
        if (mounted.current) onSaved("Your review has been updated.");
      } else {
        await publishPost(token, { media_type: choice.media_type, id: choice.id }, values, episode);
        if (mounted.current) onSaved("Your review is live in Activity.");
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "The review could not be saved.");
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <Modal label={label} onClose={onClose} closeDisabled={busy}>
      <h2>{label}</h2>
      {!episode && <p className="muted">Choose a title, add a rating, and optionally write a review.</p>}
      <form onSubmit={submit} className="composer">
        {!post && choosingTitle && (
          <>
            <label htmlFor="title-search">Search movies and shows</label>
            <div className="composer-search">
              <input
                ref={searchInput}
                id="title-search"
                type="search"
                placeholder="Movie or show title"
                value={query}
                maxLength={200}
                aria-invalid={!!error && !choice}
                aria-describedby={error && !choice ? errorId : undefined}
                disabled={busy}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void search(event);
                  }
                }}
              />
              <button type="button" className="secondary" onClick={search} disabled={busy || searching || !query.trim()}>
                {searching ? "Searching…" : "Search"}
              </button>
            </div>
            {searchError && (
              <p className="form-error" role="alert">
                {searchError}
              </p>
            )}
            <div className="title-choices" aria-label="Search results">
              {results?.map((item) => (
                <button
                  type="button"
                  disabled={busy}
                  key={`${item.media_type}-${item.id}`}
                  aria-pressed={choice?.id === item.id && choice?.media_type === item.media_type}
                  className={choice?.id === item.id && choice?.media_type === item.media_type ? "chosen" : ""}
                  onClick={() => {
                    setChoice({
                      media_type: item.media_type,
                      id: item.id,
                      name: item.name,
                      poster_path: item.poster_path,
                      release_date: item.release_date,
                    });
                    setError("");
                    setChoosingTitle(false);
                  }}
                >
                  <strong>{item.name}</strong>
                  <small>
                    {item.media_type === "tv" ? "TV show" : "Movie"}
                    {formatYear(item.release_date) ? ` · ${formatYear(item.release_date)}` : ""}
                  </small>
                  <span>{choice?.id === item.id && choice?.media_type === item.media_type ? "✓" : "+"}</span>
                </button>
              ))}
              {results?.length === 0 && <p className="muted">No titles found. Try another search.</p>}
            </div>
          </>
        )}
        {choice && (
          <div className="selected-title">
            <Poster name={choice.name} posterPath={choice.poster_path} size="w185" />
            <div>
              <strong>{choice.name}</strong>
              <p>
                {episode ? episodeLabel(episode) : <>
                  {choice.media_type === "tv" ? "TV show" : "Movie"}
                  {formatYear(choice.release_date) ? ` · ${formatYear(choice.release_date)}` : ""}
                </>}
              </p>
            </div>
            {!post && !episode && <button type="button" className="text-button" disabled={busy} onClick={() => setChoosingTitle(!choosingTitle)}>{choosingTitle ? "Keep this title" : "Change"}</button>}
          </div>
        )}
        <fieldset className="rating-input" disabled={busy}>
          <legend>
            Your rating <span>(required)</span>
          </legend>
          <div role="radiogroup" aria-label="Your rating" aria-required="true"
            aria-invalid={!!error && !rating} aria-describedby={error && !rating ? errorId : undefined} onKeyDown={event => {
            const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
            if (!forward && event.key !== "ArrowLeft" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const index = Math.max(0, rating * 2 - 1);
            const next = (index + (forward ? 1 : -1) + 10) % 10;
            setRating((next + 1) / 2);
            setError("");
            event.currentTarget.querySelectorAll("button")[next]?.focus();
          }}>
            {[0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5].map((value) => (
              <button
                ref={value === 0.5 ? firstRating : undefined}
                type="button"
                role="radio"
                key={value}
                aria-checked={rating === value}
                tabIndex={value === (rating || 0.5) ? 0 : -1}
                aria-label={`${value} ${value === 1 ? "star" : "stars"}`}
                className={value <= rating ? "filled" : ""}
                onClick={() => {
                  setRating(value);
                  setError("");
                }}
              >
                {value}
              </button>
            ))}
          </div>
          <span className="small muted">{rating ? `${rating} out of 5 stars` : "Choose 0.5–5 stars"}</span>
        </fieldset>
        <label htmlFor="review">
          Your review <span className="muted">(optional)</span>
        </label>
        <textarea
          id="review"
          maxLength={2000}
          rows={4}
          disabled={busy}
          placeholder="Write your review…"
          value={review}
          onChange={(event) => setReview(event.target.value)}
        />
        <span className="character-count">{review.length}/2000</span>
        <label className="spoiler-option">
          <input
            type="checkbox"
            checked={spoiler && !!review.trim()}
            disabled={busy || !review.trim()}
            onChange={(event) => setSpoiler(event.target.checked)}
          />
          <span>
            This review contains spoilers
            <small className="muted">Readers will see a warning and choose when to reveal it.</small>
          </span>
        </label>
        {error && (
          <p id={errorId} role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="composer-footer">
          <p>Your profile visibility determines who can see this post. You can edit or delete it later.</p>
          <button type="submit" className="primary" aria-disabled={busy}>
            {busy ? "Saving…" : post ? "Save changes" : "Publish review"} <span>↗</span>
          </button>
        </div>
      </form>
    </Modal>
  );
}
