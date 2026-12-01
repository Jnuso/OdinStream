import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../data/api";
import { createRecommendationCaches, formatYear, type fetchRecommendations, type MediaType, type Recommendation } from "../data/social";
import Poster from "./Poster";
import ProviderBadge from "./ProviderBadge";
import Skeleton from "./Skeleton";

type RecommendationData = Awaited<ReturnType<typeof fetchRecommendations>>;
type RecommendationCaches = ReturnType<typeof createRecommendationCaches>;
type RecommendationRequest = { cache: RecommendationCaches["all"] | undefined; retry: number };
type RecommendationResult = {
  request: RecommendationRequest;
  data?: RecommendationData;
  error?: { message: string; code?: string };
};

function recommendationReason(item: Recommendation): string {
  if (item.reason_type === "high_rating" && item.reason) return `because you rated ${item.reason} highly`;
  if (item.reason_type === "viewing_history") return "based on what you watched";
  if (item.reason_type === "watchlist") return "related to your watchlist";
  return item.reason ? `because you like ${item.reason}` : "";
}

export default function Discover({ token, onOpenTitle, onOpenAccount, onOpenFeatured, version = 0,
  cache, streamingOnly, onStreamingOnlyChange, compact = false }: {
  token: string | null;
  onOpenTitle?: (type: MediaType, id: number) => void;
  onOpenAccount?: () => void;
  onOpenFeatured?: () => void;
  version?: number;
  cache?: RecommendationCaches;
  streamingOnly?: boolean;
  onStreamingOnlyChange?: (enabled: boolean) => void;
  compact?: boolean;
}) {
  const [localFilter, setLocalFilter] = useState(false);
  const serviceFilter = streamingOnly ?? localFilter;
  const setServiceFilter = onStreamingOnlyChange ?? setLocalFilter;
  const filterButton = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<RecommendationResult>();
  const [retry, setRetry] = useState(0);
  const viewer = useMemo(() => ({ token, version }), [token, version]);
  const caches = useMemo(() => {
    if (cache) return cache;
    return viewer.token ? createRecommendationCaches(viewer.token) : undefined;
  }, [viewer, cache]);
  const activeCache = serviceFilter ? caches?.streaming : caches?.all;
  const request = useMemo(() => ({ cache: activeCache, retry }), [activeCache, retry]);
  const activeResult = result?.request === request ? result : undefined;
  const previousPartial = result?.request.cache === activeCache && result?.data?.availability_incomplete
    ? result.data : undefined;
  const data = activeResult?.data ?? activeCache?.peekFresh() ?? previousPartial;
  const recommended = data?.items;
  const recommendedError = activeResult?.error;
  const partialAvailability = serviceFilter && data?.availability_incomplete;
  const retryingAvailability = partialAvailability && !activeResult && previousPartial !== undefined;
  const needsServices = serviceFilter && recommendedError?.code === "no_streaming_services";
  const heading = serviceFilter ? "On your streaming services"
    : data?.basis === "popular" ? "Popular picks" : "For you";

  useEffect(() => {
    if (!request.cache) return;
    let active = true;
    request.cache.load()
      .then(data => {
        if (active) setResult({ request, data });
      })
      .catch(error => {
        if (!active) return;
        const code = error instanceof ApiError ? error.code : undefined;
        const canKeepPicks = !code || code === "recommendations_unavailable" || code === "server_unavailable";
        setResult(previous => ({
          request,
          data: canKeepPicks && previous?.request.cache === request.cache && previous?.data?.availability_incomplete
            ? previous.data : undefined,
          error: {
            message: error instanceof Error ? error.message : "Recommendations are unavailable.",
            code,
          },
        }));
      });
    return () => { active = false; };
  }, [request]);

  const retryPicks = () => {
    activeCache?.invalidate();
    setRetry(value => value + 1);
  };

  const showAllPicks = <button type="button" className="secondary" onClick={() => {
    setServiceFilter(false);
    filterButton.current?.focus();
  }}>Show all picks</button>;

  return (
    <section className={compact ? "home-picks" : "discover-page"} aria-label={compact ? "For you" : undefined}>
      {compact ? <div className="home-section-heading">
        <h2>For you</h2>
        <div className="home-picks-actions">
          <button ref={filterButton} type="button" className="service-chip" aria-pressed={serviceFilter}
            onClick={() => setServiceFilter(!serviceFilter)}>On my services</button>
          <button type="button" className="text-button" onClick={onOpenAccount}>Tune picks</button>
        </div>
      </div> : <div className="page-heading"><div><h1>Discover</h1><p>Movies and shows picked for your tastes.</p></div></div>}
      {!token ? <div className="empty">
        <h2>Find picks for you</h2>
        <p>Sign in and choose a few favorites to get recommendations.</p>
        <button className="primary" onClick={onOpenAccount}>Sign in</button>
        <button className="secondary" onClick={onOpenFeatured}>Browse Featured</button>
      </div> : <>
        {!compact && <div className="discover-services">
          <button ref={filterButton} type="button" className="secondary" aria-pressed={serviceFilter}
            onClick={() => setServiceFilter(!serviceFilter)}>
            Filter by my streaming services: {serviceFilter ? "On" : "Off"}
          </button>
          <button type="button" className="secondary" onClick={onOpenAccount}>
            {needsServices ? "Manage streaming services" : "Manage tastes and services"}
          </button>
        </div>}
        <section className="recommendations" aria-label="Recommended titles">
          {!compact && <div className="section-heading"><h2>{heading}</h2></div>}
          {(recommendedError || partialAvailability) && <div>
            {recommendedError ? <p className="form-error" role="alert">{recommendedError.message}</p>
              : <p role="status">{retryingAvailability ? "Checking for more picks…" : "Some streaming availability could not be checked."}</p>}
            <div className="discover-services">
              {!needsServices && <button type="button" className="secondary" disabled={retryingAvailability} onClick={retryPicks}>Try again</button>}
              {serviceFilter && showAllPicks}
            </div>
          </div>}
          {!recommended ? !recommendedError && <Skeleton key={`${serviceFilter}-${retry}`} label="Loading recommendations…" variant="posters" waking />
            : recommended.length === 0 ? <div className="empty">
              <h3>{serviceFilter ? "No picks on your saved services" : "No recommendations yet"}</h3>
              {serviceFilter ? showAllPicks : <>
                <p>{compact ? "Choose genres in Tastes, or favorite a title or person while browsing." : "Pick genres in Account, or favorite a title or person while browsing."}</p>
                <button type="button" className="secondary" onClick={onOpenFeatured}>{compact ? "See trending" : "Browse Featured"}</button>
              </>}
            </div> : (
            <div className="discover-results recommendation-grid">
              {recommended.map((item) => {
                const reason = recommendationReason(item);
                return (
                  <button
                    key={`${item.media_type}-${item.id}`}
                    className="discover-result"
                    onClick={() => onOpenTitle?.(item.media_type, item.id)}
                  >
                    <span className="provider-poster">
                      <Poster name={item.name} posterPath={item.poster_path} size="w185" />
                      <ProviderBadge mediaType={item.media_type} id={item.id} providers={item.subscription_providers} />
                    </span>
                    <span>
                      <strong>{item.name}</strong>
                      <small>
                        {item.media_type === "tv" ? "TV show" : "Movie"}
                        {formatYear(item.release_date) ? ` · ${formatYear(item.release_date)}` : ""}
                        {!compact && reason ? ` · ${reason}` : ""}
                      </small>
                      {compact && <span className="recommendation-reason">{reason || (data?.basis === "popular" ? "Popular pick" : "Recommended for you")}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </>}
    </section>
  );
}
