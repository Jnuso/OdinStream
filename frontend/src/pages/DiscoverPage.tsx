import { useAppContext } from "../AppContext";
import { usePage } from "../data/usePage";
import { navigateRoute } from "../data/navigation";
import type { DiscoverRoute } from "../data/routes";
import type { TitleSummary } from "../data/social";
import { titleKey } from "../data/tracking";
import { useTitleDetails } from "./useTitlePageData";
import { useTracking } from "../components/TrackingContext";
import { titleMeta } from "../data/titleMeta";
import { Artwork, PreviewLink, QueueButton } from "../components/MediaCard";
import { MediaFilters, PosterShelf } from "../components/Browse";
import { usePicks } from "../components/usePicks";
import RouteLink from "../components/RouteLink";
import Skeleton from "../components/Skeleton";

function Feature({ title }: { title: TitleSummary }) {
  const { detail } = useTitleDetails(title);
  const tracking = useTracking();
  return <section className="feature-hero" aria-label="Tonight’s feature">
    <Artwork hero name={title.name} src={title.backdrop_path || detail?.backdrop_path || title.poster_path} />
    <div>
      <span className="kicker">Tonight’s feature</span>
      <h2>{title.name}</h2>
      <p className="feature-meta">{titleMeta(title, detail)}</p>
      <p className="feature-description">{title.overview || detail?.overview}</p>
      <div className="controls-line">
        <button className="primary" onClick={() => tracking.preview(title)}>View details</button>
        <QueueButton title={title} />
      </div>
    </div>
  </section>;
}

export default function DiscoverPage({ route }: { route: DiscoverRoute }) {
  const { caches } = useAppContext();
  const picks = usePicks();
  const { media, shelf } = route;
  const trending = usePage(!picks.streaming ? caches.discovery.trending : undefined, 0, !picks.kept);
  const pool = media ? picks[media].all : [...picks.movie.all, ...picks.tv.all];
  const kept = picks.kept;
  const first = kept ? media ? kept[media].all : [...kept.movie.all, ...kept.tv.all] : [];
  const trends = picks.streaming ? pool : (trending.data?.items ?? []).filter(item => !media || item.media_type === media);
  const candidates = first.length ? first : pool;
  const feature = candidates.find(title => title.backdrop_path) ?? candidates[0] ?? (picks.pending ? undefined : trends[0]);
  const other = (title: TitleSummary) => !feature || titleKey(title) !== titleKey(feature);
  const groupTitle = media === "tv" ? "TV shows" : media === "movie" ? "Movies" : "Movies and TV shows";
  const trendLabel = picks.streaming ? "On your services" : "Trending now";
  const title = shelf === "gems" ? `${media === "tv" ? "TV" : media === "movie" ? "Movie" : ""} hidden gems`.trim()
    : shelf === "trending" ? trendLabel : groupTitle;
  const showTrending = shelf === "trending" && !picks.streaming;
  const items = shelf === "trending" ? trends : shelf === "gems" ?
    media ? picks[media].gems : [...picks.movie.gems, ...picks.tv.gems] : pool;
  return <div className="personal-page discover-page" onClickCapture={picks.preserve} onFocusCapture={picks.preserve}>
    {shelf ? <>
      <RouteLink className="link-action" to={{ name: "discover", media }}>‹ Back to Discover</RouteLink>
      <h1>{title}</h1>
    </> : <>
      <h1 className="sr-only">Discover</h1>
      {feature ? <Feature key={titleKey(feature)} title={feature} />
        : picks.pending && <Skeleton label="Loading tonight’s feature…" variant="rows" count={3} waking />}
    </>}
    <div className="browse-toolbar">
      <MediaFilters value={media} change={value => navigateRoute({ ...route, media: value })} />
      {picks.toggle}
    </div>
    {!showTrending && picks.message}
    {trending.error && (!shelf || showTrending) && <p className="quiet-state" role="alert">Trending titles couldn’t load.
      <button className="link-action" onClick={trending.retry}>Retry</button></p>}
    {shelf ? (showTrending ? !trending.error || !!items.length : !picks.unavailable) &&
      <PosterShelf items={items} label={title} variant="label" grid waking
        loading={showTrending ? trending.loading : picks.pending} /> : <>
      {(trending.loading || trends.some(other)) && <section>
        <div className="shelf-heading"><h2>{trendLabel}</h2>
          <RouteLink className="link-action" to={{ ...route, shelf: "trending" }}>View all</RouteLink>
        </div>
        {trending.loading ? <Skeleton label="Loading trends…" variant="rows" count={2} /> :
          <div className="trending-stills">
            {trends.filter(other).slice(0, 3).map(title => <PreviewLink key={titleKey(title)} title={title}>
              <div><Artwork name={title.name} src={title.backdrop_path || title.poster_path} /></div>
              <strong>{title.name}</strong>
            </PreviewLink>)}
          </div>}
      </section>}
      {!picks.unavailable && (["movie", "tv"] as const).filter(type => !media || type === media).map(type => {
        const label = type === "movie" ? "Films to explore" : "TV shows";
        return <section key={type}>
          <div className="shelf-heading"><h2>{label}</h2>
            <RouteLink className="link-action" to={{ name: "discover", media: type, shelf: "explore" }}>View all</RouteLink>
          </div>
          <PosterShelf items={picks[type].all.filter(other)} label={label} loading={picks.pending} />
        </section>;
      })}
    </>}
  </div>;
}
