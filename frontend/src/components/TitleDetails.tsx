import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Modal from "./Modal";
import Poster from "./Poster";
import PostCard from "./PostCard";
import ShowProgress from "./ShowProgress";
import ShareTitle from "./ShareTitle";
import Skeleton from "./Skeleton";
import ActorCredits, { ActorPortrait, type Actor, type CreditRole } from "./ActorCredits";
import { api } from "../data/api";
import { cachedCatalog } from "../data/catalogCache";
import { viewingStatuses, viewingStatusLabels, type SavedEntry } from "../data/libraryCache";
import { formatYear, type MediaType, type Post, type TitleSummary } from "../data/social";
import { countryName, regionOptions, saveRegion, savedRegion } from "../data/region";

const CAST_PAGE_SIZE = 7;

type Title = {
  id: number;
  media_type: MediaType;
  name: string;
  release_date: string | null;
  overview: string;
  poster_path: string | null;
};
type Details = Title & {
  runtime: number | null;
  genres: string[];
  seasons: { season_number: number; name: string; episode_count: number }[];
  availability: Availability;
  cast?: { id: number; name: string; profile_path: string | null; characters: string[] }[];
  creators?: Actor[];
  directors?: Actor[];
};
type Availability = {
  region?: string; link: string | null; flatrate: string[]; rent: string[]; buy: string[]; available_regions?: string[];
};
type Episode = { episode_number: number; name: string; overview: string; air_date: string | null; directors?: Actor[] };
type LibraryCheck = { token: string; mediaType: MediaType; id: number; entry: SavedEntry | null; error?: string };
type ReviewPage = { items: Post[]; following?: { count: number; average: number | null } };

function PeopleCredits({ people, role, onSelect, Heading = "h3" }: {
  people?: Actor[]; role: "director" | "creator"; onSelect: (person: Actor) => void; Heading?: "h3" | "h4";
}) {
  if (!people?.length) return null;
  return (
    <section className="title-cast">
      <Heading>{role === "director" ? "Directed by" : "Created by"}</Heading>
      <ul className="title-cast-list">
        {people.map(person => (
          <li key={person.id}>
            <button className="title-cast-card" onClick={() => onSelect(person)}>
              <ActorPortrait actor={person} size="w185" />
              <strong>{person.name}</strong>
              <span className="muted" aria-hidden="true">{role === "director" ? "Director" : "Creator"}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function TitleDetails({ selection, token, viewerId, reloadKey = 0, onClose, onReview, onOpenProfile, onEdit, onOpenTitle, onSaved, onProgressChange, onFavoriteChange }: {
  selection: { media_type: MediaType; id: number }; token: string | null; viewerId?: string; reloadKey?: number;
  onClose: () => void; onReview?: (title: TitleSummary) => void;
  onOpenProfile?: (id: string) => void; onEdit?: (post: Post) => void;
  onOpenTitle: (type: MediaType, id: number) => void;
  onSaved?: () => void;
  onProgressChange?: () => void;
  onFavoriteChange?: () => void;
}) {
  const [detail, setDetail] = useState<Details | null>(null);
  const [region, setRegion] = useState(savedRegion);
  const [regional, setRegional] = useState<{ title: string; data: Availability } | null>(null);
  const [availabilityError, setAvailabilityError] = useState("");
  const [availabilityRetry, setAvailabilityRetry] = useState(0);
  const [detailError, setDetailError] = useState("");
  const [detailRetry, setDetailRetry] = useState(0);
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  const [episodeError, setEpisodeError] = useState("");
  const [selectedSeason, setSelectedSeason] = useState<number>();
  const [saveMessage, setSaveMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [reviews, setReviews] = useState<ReviewPage | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const [libraryCheck, setLibraryCheck] = useState<LibraryCheck | null>(null);
  const [libraryRetry, setLibraryRetry] = useState(0);
  const [progressOpen, setProgressOpen] = useState(false);
  const [visibleCastCount, setVisibleCastCount] = useState(CAST_PAGE_SIZE);
  const [selectedPerson, setSelectedPerson] = useState<{ person: Actor; role: CreditRole } | null>(null);
  const openDirector = (person: Actor) => setSelectedPerson({ person, role: "director" });
  const cast = detail?.cast ?? [];
  const detailRequest = useRef(0);
  const seasonRequest = useRef(0);
  const savePending = useRef(false);
  const sessionScope = useRef({ token, viewerId });
  useLayoutEffect(() => { sessionScope.current = { token, viewerId }; }, [token, viewerId]);
  const statusControl = useRef<HTMLSelectElement>(null);
  const focusSavedStatus = useRef(false);
  const currentLibraryCheck = detail && libraryCheck?.token === token && libraryCheck.mediaType === detail.media_type && libraryCheck.id === detail.id ? libraryCheck : null;
  const savedEntry = currentLibraryCheck?.entry;
  const ownReview = reviews?.items.find(post => post.author.id === viewerId);
  const followingReviews = reviews?.items.filter(post => post.viewer_follows) ?? [];
  const otherReviews = reviews?.items.filter(post => !post.viewer_follows) ?? [];

  useEffect(() => {
    if (focusSavedStatus.current && savedEntry?.id && !saving) {
      focusSavedStatus.current = false;
      statusControl.current?.focus();
    }
  }, [savedEntry?.id, saving]);

  useEffect(() => {
    const request = ++detailRequest.current;
    const initialRegion = savedRegion();
    cachedCatalog<Details>(`/api/catalog/${selection.media_type}/${selection.id}${initialRegion === "US" ? "" : `?region=${initialRegion}`}`)
      .then(data => { if (request === detailRequest.current) setDetail(data); })
      .catch(err => { if (request === detailRequest.current) setDetailError(err instanceof Error ? err.message : "Could not load title details."); });
    return () => { detailRequest.current += 1; seasonRequest.current += 1; };
  }, [selection.media_type, selection.id, detailRetry]);

  const titleKey = detail ? `${detail.media_type}/${detail.id}` : "";
  const regionalAvailability = regional?.title === titleKey ? regional.data : null;
  const availability = [regionalAvailability, detail?.availability]
    .find(option => option && (option.region ?? "US") === region) ?? null;
  const availableRegions = regionalAvailability?.available_regions ?? detail?.availability?.available_regions ?? [];

  useEffect(() => {
    if (!detail || (detail.availability?.region ?? "US") === region) return;
    let active = true;
    api<Availability>(`/api/catalog/${detail.media_type}/${detail.id}/availability?region=${region}`)
      .then(data => { if (active) setRegional({ title: `${detail.media_type}/${detail.id}`, data }); })
      .catch(err => { if (active) setAvailabilityError(err instanceof Error ? err.message : "Could not load watch options."); });
    return () => { active = false; };
  }, [detail, region, availabilityRetry]);

  function chooseRegion(value: string) {
    saveRegion(value);
    setAvailabilityError("");
    setRegion(value);
  }

  async function openSeason(season: number) {
    if (!detail) return;
    const request = ++seasonRequest.current;
    setSelectedSeason(season);
    setEpisodes(null);
    setEpisodeError("");
    try {
      const data = await cachedCatalog<{ episodes: Episode[] }>(`/api/catalog/tv/${detail.id}/seasons/${season}`);
      if (request === seasonRequest.current) setEpisodes(data.episodes);
    } catch (err) {
      if (request === seasonRequest.current) setEpisodeError(err instanceof Error ? err.message : "Could not load episodes.");
    }
  }

  async function saveStatus(status: string, trigger: HTMLElement) {
    if (!token || !detail || !currentLibraryCheck || currentLibraryCheck.error || savePending.current || savedEntry?.status === status) return;
    const request = detailRequest.current;
    savePending.current = true;
    setSaving(true);
    setSaveMessage("");
    try {
      const entry = savedEntry
        ? await api<SavedEntry>(`/api/me/saved-titles/${savedEntry.id}`, token, {
          method: "PATCH", body: JSON.stringify({ status }),
        })
        : await api<SavedEntry>("/api/me/saved-titles", token, {
          method: "POST", body: JSON.stringify({ media_type: detail.media_type, tmdb_id: detail.id, status }),
        });
      if (request !== detailRequest.current || sessionScope.current.viewerId !== viewerId) return;
      onSaved?.();
      focusSavedStatus.current = !savedEntry && document.activeElement === trigger;
      setSaveMessage(savedEntry ? `Status changed to ${viewingStatusLabels[status]}.` : "Added to your watchlist.");
      if (sessionScope.current.token === token) {
        setLibraryCheck({ token, mediaType: detail.media_type, id: detail.id,
          entry: { id: entry?.id ?? savedEntry?.id ?? "", media_type: detail.media_type, tmdb_id: detail.id, status } });
      } else {
        // A check made with the renewed token may predate this successful write.
        setLibraryCheck(null);
        setLibraryRetry(value => value + 1);
      }
    } catch (err) {
      if (request === detailRequest.current) setSaveMessage(err instanceof Error ? err.message : "Could not save title.");
    } finally {
      if (request === detailRequest.current) {
        savePending.current = false;
        setSaving(false);
      }
    }
  }

  useEffect(() => {
    if (!detail || !token) return;
    let active = true;
    setReviewError("");
    api<ReviewPage>(`/api/titles/${detail.media_type}/${detail.id}/posts`, token)
      .then(data => { if (active) setReviews(data); })
      .catch(err => { if (active) setReviewError(err instanceof Error ? err.message : "Could not load reviews."); });
    return () => { active = false; };
  }, [detail, token, reloadKey, reviewAttempt]);

  useEffect(() => {
    if (!detail || !token) return;
    let active = true;
    const identity = { token, mediaType: detail.media_type, id: detail.id };
    async function checkLibrary() {
      try {
        let offset: number | null = 0;
        while (offset !== null) {
          const page: { items: SavedEntry[]; next_offset?: number | null } = await api(
            `/api/me/saved-titles?media_type=${identity.mediaType}&limit=50&offset=${offset}`, token!);
          if (!active) return;
          const saved = page.items.find(item => item.media_type === identity.mediaType && item.tmdb_id === identity.id);
          if (saved) { setLibraryCheck({ ...identity, entry: saved }); return; }
          offset = page.next_offset ?? null;
        }
        if (active) setLibraryCheck({ ...identity, entry: null });
      } catch {
        if (active) setLibraryCheck({ ...identity, entry: null, error: "Could not check your library." });
      }
    }
    void checkLibrary();
    return () => { active = false; };
  }, [detail, token, libraryRetry]);

  const reviewList = (items: Post[]) => <div className="post-list">{items.map(post =>
    <PostCard key={post.id} post={post} isOwn={post.author.id === viewerId} token={token} compact
      onOpenProfile={id => { onClose(); onOpenProfile?.(id); }}
      onOpenTitle={onOpenTitle} onEdit={() => {}} onDelete={() => {}} />)}</div>;

  return <><Modal className="title-dialog title-details-dialog" label={detail ? `${detail.name} details` : "Title details"} onClose={onClose}>
    {detailError ? <><h2>Couldn’t load this title</h2><p className="form-error" role="alert">{detailError}</p><button className="secondary" onClick={() => { setDetailError(""); setDetailRetry(value => value + 1); }}>Try again</button></>
      : !detail ? <Skeleton label="Loading title details…" variant="rows" count={1} waking />
      : <>
          <div className="discover-detail">
            <Poster name={detail.name} posterPath={detail.poster_path} size="w342" />
            <div>
              <h2>{detail.name}</h2>
              <p className="title-detail-meta muted">
                {detail.media_type === "tv" ? "TV show" : "Movie"}
                {formatYear(detail.release_date) ? ` · ${formatYear(detail.release_date)}` : ""}
                {detail.runtime ? ` · ${detail.runtime} min` : ""}
              </p>
              {detail.genres.length > 0 && <p className="muted">{detail.genres.join(", ")}</p>}
              <p>{detail.overview || "No description available."}</p>
            <div className="discover-save">
              {token ? (
                <>
                {currentLibraryCheck?.error ? <button className="secondary" onClick={() => { setLibraryCheck(null); setLibraryRetry(value => value + 1); }}>Retry library check</button>
                  : savedEntry?.id ? <select ref={statusControl} className="library-status" aria-label="Viewing status" value={savedEntry.status}
                      aria-disabled={saving} onChange={event => void saveStatus(event.target.value, event.currentTarget)}>
                      {viewingStatuses[detail.media_type].map(status => <option key={status} value={status}>{viewingStatusLabels[status]}</option>)}
                    </select>
                    : <button className={savedEntry ? "secondary" : "primary"} disabled={!currentLibraryCheck || !!savedEntry} aria-disabled={saving}
                        onClick={event => void saveStatus("watchlist", event.currentTarget)}>
                        {saving ? "Adding…" : !currentLibraryCheck ? "Checking library…" : savedEntry?.status === "watchlist"
                          ? "✓ In your watchlist" : savedEntry ? viewingStatusLabels[savedEntry.status] : "Add to watchlist"}
                      </button>}
                {onReview && <button className="secondary" disabled={!reviews} onClick={() => {
                  if (ownReview && onEdit) onEdit(ownReview); else onReview(detail);
                }}>{ownReview && onEdit ? "Edit rating" : "Rate"}</button>}
                {savedEntry?.id && detail.media_type === "tv" && <button className="secondary" aria-expanded={progressOpen}
                  onClick={() => setProgressOpen(value => !value)}>Episode progress</button>}
                </>
              ) : (
                <p>Sign in to save or rate this title.</p>
              )}
              {saveMessage && <p role="status">{saveMessage}</p>}
              {currentLibraryCheck?.error && <p className="form-error" role="alert">{currentLibraryCheck.error}</p>}
            </div>
            <ShareTitle title={detail} token={token} />
            </div>
          </div>
          {progressOpen && token && savedEntry?.id && <ShowProgress key={savedEntry.id} token={token}
            entry={{ ...savedEntry, title: detail }} expanded onActivityChange={onProgressChange} showNext={false} />}
          <div className="title-detail-panels">
            <section className="discover-watch" aria-busy={!availability && !availabilityError}>
              <div className="watch-heading">
                <h3 id="where-to-watch">Where to watch in {countryName(region)}</h3>
                <label className="watch-region">
                  <span>Country</span>
                  <select value={region} onChange={event => chooseRegion(event.target.value)}>
                    {regionOptions(availableRegions, region).map(option => (
                      <option key={option.code} value={option.code}>{option.name}</option>
                    ))}
                  </select>
                </label>
              </div>
              {availabilityError ? <div role="alert">
                  <p className="form-error">{availabilityError}</p>
                  <button className="text-button" onClick={() => { setAvailabilityError(""); setAvailabilityRetry(value => value + 1); }}>Retry watch options</button>
                </div>
                : !availability ? <Skeleton label="Loading watch options…" variant="rows" count={2} />
                : <>
                  {([
                    ["flatrate", "Stream"],
                    ["rent", "Rent"],
                    ["buy", "Buy"],
                  ] as const).map(
                    ([key, label]) =>
                      availability[key].length > 0 && (
                        <p className="title-provider-row" key={key}>
                          <strong>{label}</strong> <span>{availability[key].join(", ")}</span>
                        </p>
                      ),
                  )}
                  {!availability.flatrate.length && !availability.rent.length && !availability.buy.length && (
                    <p>Availability information is not available for this country.</p>
                  )}
                  {availability.link && (
                    <a href={availability.link} target="_blank" rel="noreferrer">
                      View watch options on TMDB
                    </a>
                  )}
                </>}
              <p className="muted">Availability data provided by JustWatch.</p>
            </section>
            <section className="title-reviews">
              <h3>Ratings &amp; reviews</h3>
              {!token ? <p className="muted">Sign in to read and share reviews.</p>
                : reviewError ? <div role="alert"><p className="form-error">{reviewError}</p>
                  <button className="text-button" onClick={() => setReviewAttempt(value => value + 1)}>Retry reviews</button></div>
                : reviews === null ? <Skeleton label="Loading reviews…" variant="posts" count={2} />
                : reviews.items.length === 0 ? <p className="muted">No reviews yet. Share what you thought.</p>
                : <>
                  {reviews.following && reviews.following.count > 0 && reviews.following.average !== null && <div className="following-reviews">
                    <p>{reviews.following.count} {reviews.following.count === 1 ? "person" : "people"} you follow rated this <strong>{Number(reviews.following.average.toFixed(1))}★</strong> on average</p>
                    {reviewList(followingReviews)}
                  </div>}
                  {reviewList(otherReviews)}
                </>}
            </section>
          </div>
          {detail.seasons.length > 0 && (
            <section className="discover-seasons">
              <h3>Seasons</h3>
              {detail.seasons.map((season) => (
                <button className="secondary" key={season.season_number} aria-pressed={selectedSeason === season.season_number}
                  onClick={() => void openSeason(season.season_number)}>
                  {season.name} ({season.episode_count})
                </button>
              ))}
              {episodeError && selectedSeason !== undefined && <div>
                <p className="form-error" role="alert">{episodeError}</p>
                <button type="button" className="secondary" onClick={() => void openSeason(selectedSeason)}>Retry season episodes</button>
              </div>}
              {selectedSeason !== undefined && !episodes && !episodeError && <Skeleton label="Loading season episodes…" variant="episodes" />}
              {episodes &&
                (episodes.length ? (
                  <ol>
                    {episodes.map((episode) => (
                      <li key={episode.episode_number}>
                        <strong>{episode.name || `Episode ${episode.episode_number}`}</strong>
                        {episode.air_date && ` · ${episode.air_date}`}
                        {episode.overview && <p>{episode.overview}</p>}
                        <PeopleCredits people={episode.directors} role="director" Heading="h4" onSelect={openDirector} />
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No episode information available.</p>
                ))}
            </section>
          )}
          {detail.media_type === "tv"
            ? <PeopleCredits people={detail.creators} role="creator" onSelect={person => setSelectedPerson({ person, role: "creator" })} />
            : <PeopleCredits people={detail.directors} role="director" onSelect={openDirector} />}
          {(detail.media_type === "tv" || cast.length > 0) && (
            <section className="title-cast">
              <h3>Cast</h3>
              {cast.length === 0 ? <p className="muted">Cast information is unavailable.</p> : (
                <ul className="title-cast-list">
                  {cast.slice(0, visibleCastCount).map(actor => (
                    <li key={actor.id}>
                      <button className="title-cast-card" onClick={() => setSelectedPerson({ person: actor, role: "acting" })}>
                        <ActorPortrait actor={actor} size="w185" />
                        <strong>{actor.name}</strong>
                        {actor.characters.length > 0 && <span className="muted">{actor.characters.join(", ")}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {cast.length > visibleCastCount && (
                <button className="secondary" onClick={() => setVisibleCastCount(count => count + CAST_PAGE_SIZE)}>
                  Show more cast
                </button>
              )}
            </section>
          )}
      </>}
  </Modal>
    {selectedPerson && (
      <ActorCredits key={`${selectedPerson.role}:${selectedPerson.person.id}`} actor={selectedPerson.person}
        role={selectedPerson.role} currentTitle={{ ...selection, name: detail?.name }}
        token={token} onFavoriteChange={onFavoriteChange}
        onClose={() => setSelectedPerson(null)} onOpenTitle={onOpenTitle} />
    )}
  </>;
}
