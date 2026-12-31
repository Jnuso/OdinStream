import { catalogImageUrl } from "../data/catalogCache";
import { isDemo } from "../data/demoMode";
import { backLabel } from "../data/navigation";
import { useLibraryEntry, useReviews, useTitleDetails, useWatchRegion } from "./useTitlePageData";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { TrackingContext } from "../components/TrackingContext";
import TitleOverview from "../components/TitleOverview";
import RouteLink from "../components/RouteLink";
import Poster from "../components/Poster";
import CatalogImagePreview from "../components/CatalogImagePreview";
import ReviewCard from "../components/ReviewCard";
import ShowProgress from "../components/ShowProgress";
import ShareTitle from "../components/ShareTitle";
import Skeleton from "../components/Skeleton";
import { ActorPortrait, type CastCrewMember } from "../components/ActorPortrait";
import { cachedCatalog, prefetchPerson, scheduleCatalogPrefetch, seasonPath } from "../data/catalogCache";
import { viewingStatuses, viewingStatusLabels } from "../data/libraryCache";
import { episodeLabel, formatYear, reviewPath, type MediaType, type Review, type ReviewEpisode, type TitleSummary } from "../data/social";
import { countryName, regionOptions } from "../data/region";

const CAST_PAGE_SIZE = 7;
const releaseDateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

type Episode = { episode_number: number; name: string | null; overview: string; air_date: string | null; directors?: CastCrewMember[] };
type WriteReview = (title: TitleSummary, episode?: ReviewEpisode) => void;
type EditReview = (post: Review) => void;

function CompactReviews({ items, token, viewerId }: { items: Review[]; token: string | null; viewerId?: string }) {
  return <div className="post-list">{items.map(post =>
    <ReviewCard key={post.id} post={post} isOwn={post.author.id === viewerId} token={token} compact
      onEdit={() => {}} onDelete={() => {}} />)}</div>;
}

function EpisodeReviews({ title, episode, token, viewerId, reloadKey, onReview, onEdit }: {
  title: TitleSummary; episode: ReviewEpisode; token: string | null; viewerId?: string; reloadKey: number;
  onReview?: WriteReview; onEdit?: EditReview;
}) {
  const { reviews, reviewError, retryReviews } = useReviews(reviewPath(title, episode), token, reloadKey);
  const ownReview = reviews?.items.find(post => post.author.id === viewerId);
  const label = episodeLabel(episode);
  return <section className="title-reviews episode-reviews" aria-label={`Reviews for ${label}`}>
    {!token ? <p><RouteLink to={{ name: "account" }}>Sign in</RouteLink> to read and share episode reviews.</p>
      : reviewError ? <div role="alert">
        <p className="form-error">{reviewError}</p>
        <button className="text-button" onClick={retryReviews}>Retry episode reviews</button>
      </div>
      : !reviews ? <Skeleton label="Loading episode reviews…" variant="posts" count={1} />
      : <>
        {ownReview && onEdit
          ? <button className="secondary" onClick={() => onEdit(ownReview)}>Edit episode review</button>
          : !ownReview && onReview && <button className="secondary" onClick={() => onReview(title, episode)}>Write episode review</button>}
        {reviews.items.length
          ? <CompactReviews items={reviews.items} token={token} viewerId={viewerId} />
          : <p className="muted">No reviews for this episode yet.</p>}
      </>}
  </section>;
}

function PeopleCredits({ people, role, Heading = "h3" }: {
  people?: CastCrewMember[]; role: "director" | "creator"; Heading?: "h3" | "h4";
}) {
  if (!people?.length) return null;
  return (
    <section className="title-cast">
      <Heading>{role === "director" ? "Directed by" : "Created by"}</Heading>
      <ul className="title-cast-list">
        {people.map(person => (
          <li key={person.id}>
            <RouteLink className="title-cast-card" to={{ name: "cast-crew", id: person.id, role }}>
              <ActorPortrait actor={person} size="w185" />
              <strong>{person.name}</strong>
              <span className="muted" aria-hidden="true">{role === "director" ? "Director" : "Creator"}</span>
            </RouteLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function TitlePage({ selection, token, viewerId, reloadKey = 0, onClose, onReview, onEdit, progressAnchor, sharedProfile, onSaved, onProgressChange }: {
  selection: { media_type: MediaType; id: number }; token: string | null; viewerId?: string; reloadKey?: number;
  onClose: () => void; onReview?: WriteReview;
  onEdit?: EditReview;
  progressAnchor?: boolean;
  sharedProfile?: string;
  onSaved?: () => void;
  onProgressChange?: () => void;
}) {
  const tracking = useContext(TrackingContext);
  const modern = tracking !== null;
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  const [episodeError, setEpisodeError] = useState("");
  const [selectedSeason, setSelectedSeason] = useState<number>();
  const [reviewEpisode, setReviewEpisode] = useState<number>();
  const episodeReviewId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const statusControl = useRef<HTMLSelectElement>(null);
  const saveTrigger = useRef<HTMLButtonElement | null>(null);
  const progress = useRef<HTMLElement>(null);
  const [visibleCastCount, setVisibleCastCount] = useState(CAST_PAGE_SIZE);
  const seasonRequest = useRef(0);
  const { detail, detailError, notFound, retryDetails } = useTitleDetails(selection);
  const { reviews, reviewError, retryReviews } = useReviews(detail && !isDemo ? reviewPath(detail) : null, token, reloadKey);
  const { region, availability, availableRegions, availabilityError, chooseRegion, retryAvailability } = useWatchRegion(detail);
  const { currentLibraryCheck, savedEntry, saving, saveMessage, saveStatus, syncProgressStatus, retryLibrary } =
    useLibraryEntry(detail, tracking ? null : token, onSaved);
  const cast = detail?.cast ?? [];

  useEffect(() => {
    if (!detail) return;
    if (detail.media_type === "tv") {
      if (modern) return;
      const firstSeason = detail.seasons.find(season => season.season_number === 1);
      if (firstSeason) return scheduleCatalogPrefetch([seasonPath(detail.id, firstSeason.season_number)]);
    }
    const firstActor = detail.cast?.[0];
    if (firstActor) return prefetchPerson(firstActor.id, "acting");
  }, [detail, modern]);

  useEffect(() => {
    const trigger = saveTrigger.current;
    if (!trigger || !savedEntry?.id || saving) return;
    saveTrigger.current = null;
    if (document.activeElement === trigger || document.activeElement === document.body) statusControl.current?.focus();
  }, [savedEntry?.id, saving]);

  useEffect(() => () => { seasonRequest.current += 1; }, [selection.media_type, selection.id]);
  useEffect(() => {
    if (!detail) return;
    document.title = `${detail.name} · OdinStream`;
    heading.current?.focus({ preventScroll: true });
    return () => { document.title = "OdinStream"; };
  }, [detail]);

  useEffect(() => {
    if (progressAnchor && (detail || savedEntry?.id)) progress.current?.scrollIntoView?.({ block: "start" });
  }, [progressAnchor, savedEntry?.id, detail]);

  const ownReview = reviews?.items.find(post => post.author.id === viewerId);
  const followingReviews = reviews?.items.filter(post => post.author.id !== viewerId && post.viewer_follows) ?? [];
  const otherReviews = reviews?.items.filter(post => post.author.id !== viewerId && !post.viewer_follows) ?? [];

  async function openSeason(season: number) {
    if (!detail) return;
    const request = ++seasonRequest.current;
    setSelectedSeason(season);
    setReviewEpisode(undefined);
    setEpisodes(null);
    setEpisodeError("");
    try {
      const data = await cachedCatalog<{ episodes: Episode[] }>(seasonPath(detail.id, season));
      if (request === seasonRequest.current) setEpisodes(data.episodes);
    } catch (err) {
      if (request === seasonRequest.current) setEpisodeError(err instanceof Error ? err.message : "Could not load episodes.");
    }
  }

  const creators = detail && <>
          {detail.media_type === "tv"
            ? <PeopleCredits people={detail.creators} role="creator" />
            : <PeopleCredits people={detail.directors} role="director" />}
  </>;
  const credits = detail && <>
    {!tracking && creators}
          {(detail.media_type === "tv" || cast.length > 0) && (
            <section className="title-cast">
              <h3>Cast &amp; crew</h3>
              {cast.length === 0 ? <p className="muted">Cast information is unavailable.</p> : (
                <ul className="title-cast-list">
                  {cast.slice(0, visibleCastCount).map(actor => (
                    <li key={actor.id}>
                      <RouteLink className="title-cast-card" to={{ name: "cast-crew", id: actor.id, role: "acting" }}>
                        <ActorPortrait actor={actor} size="w185" />
                        <strong>{actor.name}</strong>
                        {actor.characters.length > 0 && <span className="muted">{actor.characters.join(", ")}</span>}
                      </RouteLink>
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
    {tracking && creators}
  </>;

  const reviewList = (items: Review[]) => <CompactReviews items={items} token={token} viewerId={viewerId} />;

  return <><section className={tracking ? "title-page personal-page title-screen" : "title-page"} aria-label={detail ? `${detail.name} details` : "Title details"}>
    <div className="title-back"><button className={tracking ? "link-action" : "secondary"} onClick={onClose}>
      {tracking && <span aria-hidden="true">‹&nbsp; </span>}{tracking ? backLabel() : "Back"}</button></div>
    {notFound ? <><h1>Title not found</h1><RouteLink to={{ name: "home" }}>Home</RouteLink></>
      : detailError ? <><h1>Couldn’t load this title</h1><p className="form-error" role="alert">{detailError}</p><button className="secondary" onClick={retryDetails}>Try again</button></>
      : !detail ? <Skeleton label="Loading title details…" variant="rows" count={1} waking />
      : <>
          {tracking ? <TitleOverview detail={detail} heading={heading} progress={progress} episodeDetails={(episode, season) =>
            <>
              {episode.air_date && <p className="muted">Aired {episode.air_date}</p>}
              <PeopleCredits people={episode.directors} role="director" Heading="h4" />
              {!isDemo && <EpisodeReviews title={detail} episode={{ season_number: season, episode_number: episode.episode_number, name: episode.name }}
                token={token} viewerId={viewerId} reloadKey={reloadKey} onReview={onReview} onEdit={onEdit} />}
            </>
          }>{credits}</TitleOverview> : <div className="catalog-detail">
            {detail.backdrop_path && <img className="title-backdrop" alt=""
              src={catalogImageUrl(detail.backdrop_path, "w780")} />}
            <CatalogImagePreview name={detail.name} path={detail.poster_path} kind="poster">
              <Poster name={detail.name} posterPath={detail.poster_path} size="w342" />
            </CatalogImagePreview>
            <div>
              <h1 ref={heading} tabIndex={-1}>{detail.name}</h1>
              <p className="title-detail-meta muted">
                {detail.media_type === "tv" ? "TV show" : "Movie"}
                {formatYear(detail.release_date) ? ` · ${formatYear(detail.release_date)}` : ""}
                {detail.runtime ? ` · ${detail.runtime} min` : ""}
              </p>
              {detail.genres.length > 0 && <p className="muted">{detail.genres.join(", ")}</p>}
              <p>{detail.overview || "No description available."}</p>
            <div className="catalog-save">
              {token ? (
                <>
                {currentLibraryCheck?.error ? <button className="secondary" onClick={retryLibrary}>Retry library check</button>
                  : savedEntry?.id ? <select ref={statusControl} className="library-status" aria-label="Viewing status" value={savedEntry.status}
                      aria-disabled={saving} onChange={event => void saveStatus(event.target.value)}>
                      {viewingStatuses[detail.media_type].map(status => <option key={status} value={status}>{viewingStatusLabels[status]}</option>)}
                    </select>
                    : <button className={savedEntry ? "secondary" : "primary"} disabled={!currentLibraryCheck || !!savedEntry} aria-disabled={saving}
                        onClick={event => {
                          if (saving) return;
                          saveTrigger.current = document.activeElement === event.currentTarget ? event.currentTarget : null;
                          void saveStatus("watchlist");
                        }}>
                        {saving ? "Adding…" : !currentLibraryCheck ? "Checking library…" : savedEntry?.status === "watchlist"
                          ? "✓ In your watchlist" : savedEntry ? viewingStatusLabels[savedEntry.status] : "Add to watchlist"}
                      </button>}
                {onReview && <button className="secondary" disabled={!reviews} onClick={() => {
                  if (ownReview && onEdit) onEdit(ownReview); else onReview(detail);
                }}>{ownReview && onEdit ? "Edit review" : "Write review"}</button>}
                </>
              ) : (
                <p><RouteLink to={{ name: "account" }}>Sign in</RouteLink> to save or review this title.</p>
              )}
              {saveMessage && <p role="status">{saveMessage}</p>}
              {currentLibraryCheck?.error && <p className="form-error" role="alert">{currentLibraryCheck.error}</p>}
            </div>
            {sharedProfile && <p><RouteLink to={token
              ? { name: "profile", id: sharedProfile, section: "overview" }
              : { name: "account", profile: sharedProfile }}>View shared profile</RouteLink></p>}
            <ShareTitle title={detail} token={token} viewerId={viewerId} />
            </div>
          </div>}
          {token && detail.media_type === "tv" && savedEntry?.id && <section ref={progress} className="title-progress" aria-label="Episode progress">
            <h2>Episode progress</h2>
            <ShowProgress key={savedEntry.id} token={token}
              entry={{ ...savedEntry, title: detail }} expanded onStatusSaved={syncProgressStatus} onActivityChange={onProgressChange} showNext={false} />
          </section>}
          <div className="title-detail-panels">
            <section className="catalog-watch" aria-busy={!availability && !availabilityError}>
              <div className="watch-heading">
                <h3>Where to watch in {countryName(region)}</h3>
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
                  <button className="text-button" onClick={retryAvailability}>Retry watch options</button>
                </div>
                : !availability ? <Skeleton label="Loading watch options…" variant="rows" count={2} />
                : <>
                  {availability.theatrical?.status === "upcoming" && (
                    <p><strong>In theaters {releaseDateFormat.format(new Date(availability.theatrical.release_date))}</strong></p>
                  )}
                  {availability.theatrical?.status === "in_theaters" && <p><strong>Currently in theaters</strong></p>}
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
                  {!availability.theatrical && !availability.flatrate.length && !availability.rent.length && !availability.buy.length && (
                    <p>Availability information is not available for this country.</p>
                  )}
                  {availability.link && (
                    <a href={availability.link} target="_blank" rel="noreferrer">
                      View watch options on TMDB
                    </a>
                  )}
                </>}
              <p className="muted">{isDemo ? "Sample availability for this demo." :
                <>{availability?.theatrical && "Theater data provided by TMDB. "}Availability data provided by JustWatch.</>}</p>
            </section>
            {!isDemo && <section className="title-reviews">
              <div className="shelf-heading"><h3>Reviews</h3>
                {tracking && token && onReview && <button className="secondary" disabled={!reviews} onClick={() => {
                  if (ownReview && onEdit) onEdit(ownReview); else onReview(detail);
                }}>{ownReview && onEdit ? "Edit review" : "Write review"}</button>}
              </div>
              {detail.tmdb_vote_average != null && <p>TMDB community rating <strong>
                {tracking ? `${detail.tmdb_vote_average.toFixed(1)} / 10` : `${(Math.round(detail.tmdb_vote_average * 5) / 10).toFixed(1)} / 5`}
              </strong></p>}
              {!token ? <p className="muted">Sign in to read and share reviews.</p>
                : reviewError ? <div role="alert"><p className="form-error">{reviewError}</p>
                  <button className="text-button" onClick={retryReviews}>Retry reviews</button></div>
                : reviews === null ? <Skeleton label="Loading reviews…" variant="posts" count={2} />
                : reviews.items.length === 0 ? <p className="muted">No reviews yet. Share what you thought.</p>
                : <>
                  {ownReview && reviewList([ownReview])}
                  {reviews.following && reviews.following.count > 0 && reviews.following.average !== null && <div className="following-reviews">
                    <p>{reviews.following.count} {reviews.following.count === 1 ? "person" : "people"} you follow rated this <strong>{Number(reviews.following.average.toFixed(1))}★</strong> on average</p>
                    {reviewList(followingReviews)}
                  </div>}
                  {reviewList(otherReviews)}
                </>}
            </section>}
          </div>
          {!tracking && detail.seasons.length > 0 && (
            <section className="catalog-seasons">
              <h3>Seasons</h3>
              {detail.seasons.map((season) => (
                <button className="secondary" key={season.season_number} aria-expanded={selectedSeason === season.season_number}
                  onClick={() => {
                    if (selectedSeason === season.season_number) {
                      seasonRequest.current += 1;
                      setSelectedSeason(undefined);
                    } else void openSeason(season.season_number);
                  }}>
                  {season.name}{season.episode_count > 0 && ` (${season.episode_count})`}
                </button>
              ))}
              {episodeError && selectedSeason !== undefined && <div>
                <p className="form-error" role="alert">{episodeError}</p>
                <button type="button" className="secondary" onClick={() => void openSeason(selectedSeason)}>Retry season episodes</button>
              </div>}
              {selectedSeason !== undefined && !episodes && !episodeError && <Skeleton label="Loading season episodes…" variant="episodes" />}
              {selectedSeason !== undefined && episodes &&
                (episodes.length ? (
                  <ol>
                    {episodes.map((episode) => {
                      const number = episode.episode_number;
                      const scope = { season_number: selectedSeason, episode_number: number, name: episode.name };
                      const expanded = reviewEpisode === number;
                      const panelId = `${episodeReviewId}-${number}`;
                      return <li key={number}>
                        <strong>{episode.name || `Episode ${number}`}</strong>
                        {episode.air_date && ` · ${episode.air_date}`}
                        {episode.overview && <p>{episode.overview}</p>}
                        <PeopleCredits people={episode.directors} role="director" Heading="h4" />
                        <button type="button" className="text-button" aria-expanded={expanded} aria-controls={panelId}
                          aria-label={`Episode reviews for ${episodeLabel(scope)}`}
                          onClick={() => setReviewEpisode(expanded ? undefined : number)}>Episode reviews</button>
                        <div id={panelId} hidden={!expanded}>
                          {expanded && <EpisodeReviews title={detail} episode={scope} token={token} viewerId={viewerId}
                            reloadKey={reloadKey} onReview={onReview} onEdit={onEdit} />}
                        </div>
                      </li>;
                    })}
                  </ol>
                ) : (
                  <p>No episode information available.</p>
                ))}
            </section>
          )}
          {tracking && !isDemo && <>
            {sharedProfile && <p><RouteLink to={token
              ? { name: "profile", id: sharedProfile, section: "overview" }
              : { name: "account", profile: sharedProfile }}>View shared profile</RouteLink></p>}
            <ShareTitle title={detail} token={token} viewerId={viewerId} />
          </>}
          {!tracking && credits}
      </>}
  </section>
  </>;
}
