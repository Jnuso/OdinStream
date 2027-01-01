import { useAppContext } from "../AppContext";
import { DEMO_URL } from "../data/demoMode";
import { PosterShelf } from "../components/Browse";
import { usePicks } from "../components/usePicks";
import ContinueWatching from "../components/ContinueWatching";
import { Artwork, MoreButton, PreviewLink } from "../components/MediaCard";
import { useTracking } from "../components/TrackingContext";
import RouteLink from "../components/RouteLink";
import { asTitle } from "../data/tracking";
import type { MediaType } from "../data/social";

function WatchlistShelf({ media }: { media: MediaType }) {
  const tracking = useTracking();
  const list = tracking.items.filter(item => item.media_type === media && item.queued_at)
    .sort((a, b) => Date.parse(b.queued_at!) - Date.parse(a.queued_at!)).slice(0, 2).map(asTitle);
  const label = media === "tv" ? "Shows on your watchlist" : "Movies on your watchlist";
  return <section>
    <div className="shelf-heading"><h2>{label}</h2>
      <RouteLink className="link-action" to={{ name: "library", status: "watchlist", media }}>View all</RouteLink>
    </div>
    {list.length ? <div className="queue-pair">{list.map(title => <article key={title.id}>
      <PreviewLink title={title}>
        <Artwork src={title.backdrop_path || title.poster_path} name={title.name} />
        <div><strong>{title.name}</strong><small>On your watchlist</small></div>
      </PreviewLink>
      <MoreButton name={title.name} onClick={() => tracking.more(title)} />
    </article>)}</div> : <p className="quiet-state">{tracking.loading ? "Loading your watchlist…" :
      tracking.error ? "Your watchlist is unavailable." : "Save something for later with + Watchlist."}
      <RouteLink className="link-action" to={{ name: "discover", media }}>Browse {media === "tv" ? "TV shows" : "movies"}</RouteLink>
    </p>}
  </section>;
}

export default function HomePage() {
  const { signedIn } = useAppContext();
  const picks = usePicks();
  return <div className="personal-page personal-home" onClickCapture={picks.preserve} onFocusCapture={picks.preserve}>
    <h1 className="sr-only">Home</h1>
    {signedIn ? <ContinueWatching /> : <div className="quiet-state welcome-login">
      <span>Track movies and shows, add ratings and find your next favorite.</span>
      <div className="controls-line">
        <a className="primary" href={DEMO_URL}>Try the demo</a>
        <a className="link-action" href="/tour.html">Watch the tour</a>
      </div>
    </div>}
    {picks.unavailable ? <>
      {signedIn && <div className="controls-line">{picks.toggle}</div>}
      {picks.message}
      {signedIn && <><WatchlistShelf media="movie" /><WatchlistShelf media="tv" /></>}
    </> : (["movie", "tv"] as const).map(media => {
      const movies = media === "movie";
      const section = movies ? "Movies" : "TV shows";
      const gems = movies ? "Movie hidden gems" : "TV hidden gems";
      return <div className="browse-group" key={media}>
        <section className="lead-shelf" aria-label={section}>
          <div className="shelf-heading">
            <h2>{section}</h2>
            {movies ? <div className="controls-line">
              {signedIn && picks.toggle}
              <button type="button" className="secondary refresh-picks" disabled={picks.loading} onClick={picks.refresh}>Refresh</button>
            </div> : <RouteLink className="link-action" to={{ name: "discover", media, shelf: "explore" }}>View all</RouteLink>}
          </div>
          {movies && picks.message}
          <PosterShelf key={picks.page} items={picks[media].main} label={section} loading={picks.pending} eager={movies}
            waking={movies && picks.loading} />
        </section>
        <section aria-label={gems}>
          <div className="shelf-heading">
            <h2>{gems}</h2>
            <RouteLink className="link-action" to={{ name: "discover", media, shelf: "gems" }}>View all</RouteLink>
          </div>
          <PosterShelf key={picks.page} items={picks[media].gems} label={gems} loading={picks.pending} />
        </section>
        {signedIn && <WatchlistShelf media={media} />}
      </div>;
    })}
  </div>;
}
