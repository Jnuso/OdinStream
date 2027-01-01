import RouteLink from "./RouteLink";
import TitleTile from "./TitleTile";
import { ServicesFilterToggle } from "./ServicesFilter";
import { useServicesFilter } from "./ServicesFilterContext";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../data/api";
import { createRecommendationCaches, publicHomePicks, type fetchRecommendations, type Recommendation, type RecommendationRow } from "../data/social";
import PosterRow from "./PosterRow";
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

function PicksRows({ rows }: { rows: RecommendationRow[] }) {
  return <div className="home-picks-groups">
    {([["movie", "Movies", "movies"], ["tv", "TV shows", "TV shows"]] as const).map(([type, heading, label]) => {
      const group = rows.filter(row => row.media_type === type);
      if (!group.length) return null;
      return <div className="home-picks-group" key={type}>
        <h3>{heading}</h3>
        {group.map(row => {
          const title = `${row.genre} ${label}`;
          return <section className="home-picks-row" aria-label={title} key={row.genre_id}>
            <h4>{row.genre}</h4>
            <PosterRow label={title} count={row.items.length}>
              {row.items.map(item => <TitleTile key={item.id} title={item} size="w342" />)}
            </PosterRow>
          </section>;
        })}
      </div>;
    })}
  </div>;
}

const isPartial = (data?: RecommendationData) => data?.availability_incomplete || data?.incomplete;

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
  const serviceFilter = Boolean(token) && (shared?.enabled ?? streamingOnly ?? localFilter);
  const setServiceFilter = shared?.setEnabled ?? onStreamingOnlyChange ?? setLocalFilter;
  const filterButton = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<RecommendationResult>();
  const [retry, setRetry] = useState(0);
  const viewer = useMemo(() => ({ token, version }), [token, version]);
  const caches = useMemo(() => {
    if (cache) return cache;
    return viewer.token ? createRecommendationCaches(viewer.token) : undefined;
  }, [viewer, cache]);
  const activeCache = !token ? publicHomePicks : serviceFilter ? caches?.streaming : caches?.all;
  const request = useMemo(() => ({ cache: activeCache, retry }), [activeCache, retry]);
  const activeResult = result?.request === request ? result : undefined;
  const previousPartial = result?.request.cache === activeCache && isPartial(result?.data)
    ? result?.data : undefined;
  const data = activeResult?.data ?? activeCache?.peekFresh() ?? previousPartial;
  const recommendedError = activeResult?.error;
  const partialAvailability = serviceFilter && data?.availability_incomplete;
  const partial = partialAvailability || data?.incomplete;
  const retrying = partial && !activeResult && previousPartial !== undefined;
  const needsServices = serviceFilter && recommendedError?.code === "no_streaming_services";
  const heading = serviceFilter ? "On your services"
    : !token || data?.basis === "popular" ? "Popular right now"
    : data?.basis === "mixed" ? "Based on your taste, plus popular picks" : "Based on your taste";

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
          data: canKeepPicks && previous?.request.cache === request.cache && isPartial(previous?.data)
            ? previous?.data : undefined,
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
        {token && <div className="home-picks-actions">
          <ServicesFilterToggle compact buttonRef={filterButton} enabled={serviceFilter} onChange={setServiceFilter} />
          <RouteLink className="text-button" to={{ name: "profile", id: "me", section: "settings", settingsSection: "taste" }}>Edit taste</RouteLink>
        </div>}
      </div>
      <div className="recommendations">
      {(recommendedError || partial) && <div>
        {recommendedError ? <p className="form-error" role="alert">{needsServices ? "Choose streaming services in Settings > Taste before filtering." : recommendedError.message}</p>
          : <p role="status">{retrying ? "Checking for more picks…"
            : partialAvailability ? "Some streaming availability could not be checked." : "Some picks couldn’t load."}</p>}
        <div className="catalog-services">
          {!needsServices && <button type="button" className="secondary" disabled={retrying} onClick={retryPicks}>Try again</button>}
          {serviceFilter && showAllPicks}
        </div>
      </div>}
      {!data ? !recommendedError && <Skeleton key={`${serviceFilter}-${retry}`} label="Loading picks…" variant="posters" waking />
        : data.rows?.length ? <PicksRows rows={data.rows} />
        : !data.items?.length ? <div className="empty">
          <h3>{serviceFilter ? "No picks on your saved services" : "No picks yet"}</h3>
          {serviceFilter ? showAllPicks : token && !data.rows && <p>Choose genres or favorites in Settings &gt; Taste.</p>}
        </div> : (
        <div className="catalog-results recommendation-grid">
          {data.items.map((item) => {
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
