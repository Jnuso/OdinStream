import { useState, type ReactNode, type RefObject } from "react";
import { useAppContext } from "../AppContext";
import { titleMeta } from "../data/titleMeta";
import type { Details } from "../pages/useTitlePageData";
import { Artwork, LogButton, MoreButton, QueueButton, Score } from "./MediaCard";
import CatalogImagePreview from "./CatalogImagePreview";
import EpisodeGuide from "./EpisodeGuide";
import type { Episode } from "../data/episodes";
import Timeline from "./Timeline";
import { Why } from "./TrackingDialogs";
import { useTracking } from "./TrackingContext";
import RouteLink from "./RouteLink";

export default function TitleOverview({ detail, heading, progress, children, episodeDetails }: {
  detail: Details; heading: RefObject<HTMLHeadingElement | null>; progress: RefObject<HTMLElement | null>;
  children: ReactNode; episodeDetails: (episode: Episode, season: number) => ReactNode;
}) {
  const { token, caches } = useAppContext();
  const tracking = useTracking();
  const [history, setHistory] = useState(false);
  const entry = tracking.item(detail);
  const series = detail.media_type === "tv";
  const explicit = entry?.rating_source === (series ? "show" : "private");
  const ratingLabel = series && entry?.rating_source === "private" ? "Episode average"
    : entry?.rating_source === "review" ? "Your review" : series ? "Your show rating" : "Your rating";
  return <>
    <div className="title-hero">
      <Artwork hero src={detail.backdrop_path || detail.poster_path} name={detail.name} />
      <span className="kicker">{series ? "TV series" : "Movie"}</span>
      <h1 ref={heading} tabIndex={-1}>{detail.name}</h1>
      <p>{titleMeta(detail, detail)}</p>
    </div>
    <div className="title-actions controls-line">
      <LogButton primary title={detail} />
      <QueueButton title={detail} />
      {token ? <button className="link-action" disabled={tracking.loading || !!tracking.error || tracking.pending(detail)}
        onClick={() => tracking.open({ view: "rate", title: detail })}>
        {explicit ? "Edit rating" : series ? "Rate show" : "Rate movie"}
      </button> : <RouteLink className="link-action" to={{ name: "account" }}>Sign in to rate</RouteLink>}
      <MoreButton name={detail.name} onClick={() => tracking.more(detail)} />
    </div>
    {tracking.error && <p className="quiet-state" role="alert">Couldn’t check your library.
      <button type="button" className="link-action" onClick={tracking.retry}>Try again</button></p>}
    <div className={`title-layout${series ? " with-episodes" : ""}`}>
      <div className="title-about">
        <p className="title-synopsis">{detail.overview || "No description available."}</p>
        <Why text={tracking.why(detail)} />
        {children}
        <div className="controls-line title-secondary">
          {entry?.rating != null && <span><Score value={entry.rating} source={ratingLabel} /> {ratingLabel}</span>}
          {explicit && entry?.episode_average != null && <span>Episode average {entry.episode_average.toFixed(1)}</span>}
          {!!entry?.plays && <button className="link-action" aria-expanded={history} aria-controls="title-history"
            onClick={() => setHistory(!history)}>{history ? "Hide history" : `Viewing history (${entry.plays})`}</button>}
          {detail.poster_path && <CatalogImagePreview name={detail.name} path={detail.poster_path} kind="poster">
            <span className="link-action">View poster</span>
          </CatalogImagePreview>}
        </div>
        {!!entry?.plays && <div id="title-history" hidden={!history}>
          {history && <Timeline key={caches.statsVersion} query={{ media: detail.media_type, id: detail.id }} />}
        </div>}
      </div>
      {series && <section ref={progress} className="title-episodes" aria-label="Episode progress">
        <EpisodeGuide show={detail} extra={episodeDetails} />
      </section>}
    </div>
  </>;
}
