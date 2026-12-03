import RouteLink from "./RouteLink";
import TitleTile from "./TitleTile";
import { ServicesFilterToggle, useServicesFilter } from "./ServicesFilter";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../data/api";
import { createRecommendationCaches, type fetchRecommendations, type Recommendation } from "../data/social";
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

export default function Picks({ token, version = 0,
  cache, streamingOnly, onStreamingOnlyChange }: {
  token: string | null;
  version?: number;
  cache?: RecommendationCaches;
  streamingOnly?: boolean;
  onStreamingOnlyChange?: (enabled: boolean) => void;
}) {
  const [localFilter, setLocalFilter] = useState(false);
  const shared = useServicesFilter();
  const serviceFilter = shared?.enabled ?? streamingOnly ?? localFilter;
  const setServiceFilter = shared?.setEnabled ?? onStreamingOnlyChange ?? setLocalFilter;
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
  const heading = serviceFilter ? "On your services"
    : data?.basis === "popular" ? "Popular right now" : "Based on your taste";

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
            message: error instanceof Error ? error.message : "Picks are unavailable.",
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
    <section className="home-picks" aria-label="Picks">
      <div className="home-section-heading">
        <div><h2>Picks</h2><p className="muted">{heading}</p></div>
        <div className="home-picks-actions">
          <ServicesFilterToggle compact buttonRef={filterButton} enabled={serviceFilter} onChange={setServiceFilter} />
          <RouteLink className="text-button" to={{ name: "profile", id: "me", section: "settings", settingsSection: "taste" }}>Edit taste</RouteLink>
        </div>
      </div>
      <div className="recommendations">
      {(recommendedError || partialAvailability) && <div>
        {recommendedError ? <p className="form-error" role="alert">{needsServices ? "Choose streaming services in Settings > Taste before filtering." : recommendedError.message}</p>
          : <p role="status">{retryingAvailability ? "Checking for more picks…" : "Some streaming availability could not be checked."}</p>}
        <div className="catalog-services">
          {!needsServices && <button type="button" className="secondary" disabled={retryingAvailability} onClick={retryPicks}>Try again</button>}
          {serviceFilter && showAllPicks}
        </div>
      </div>}
      {!recommended ? !recommendedError && <Skeleton key={`${serviceFilter}-${retry}`} label="Loading picks…" variant="posters" waking />
        : recommended.length === 0 ? <div className="empty">
          <h3>{serviceFilter ? "No picks on your saved services" : "No picks yet"}</h3>
          {serviceFilter ? showAllPicks : <p>Choose genres or favorites in Settings &gt; Taste.</p>}
        </div> : (
        <div className="catalog-results recommendation-grid">
          {recommended.map((item) => {
            const reason = recommendationReason(item);
            return (
              <TitleTile key={`${item.media_type}-${item.id}`} title={item} providers={item.subscription_providers}>
                <span className="recommendation-reason">
                  {reason || (data?.basis === "popular" ? "Popular pick" : "Based on your taste")}
                </span>
              </TitleTile>
            );
          })}
        </div>
      )}
      </div>
    </section>
  );
}
