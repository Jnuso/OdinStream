import { useState, type ReactNode } from "react";
import { catalogImageUrl } from "../data/catalogCache";
import { formatYear, type TitleSummary } from "../data/social";
import { kind } from "../data/tracking";
import more from "../assets/more.svg";
import Poster from "./Poster";
import RouteLink from "./RouteLink";
import { isDemo } from "../data/demoMode";
import { useTracking } from "./TrackingContext";

export function Score({ value, source = "Your rating" }: { value: number; source?: string }) {
  const text = `${source} · ${value.toFixed(1)} out of 10`;
  return <span className="media-score" aria-label={text} title={text}>
    <i aria-hidden="true" />{value.toFixed(1)}
  </span>;
}

export function MoreButton({ name, onClick }: { name: string; onClick: () => void }) {
  return <button type="button" className="more-button" aria-label={`More actions for ${name}`} aria-haspopup="dialog" onClick={onClick}>
    <img alt="" src={more} width="22" height="22" />
  </button>;
}

export function Artwork({ src, name, hero = false, priority = false }: {
  src?: string | null; name: string; hero?: boolean; priority?: boolean;
}) {
  const [failed, setFailed] = useState("");
  return src && src !== failed ? <img className="media-art" src={catalogImageUrl(src, hero ? "w1280" : "w780")}
    alt="" decoding="async" loading={hero || priority ? "eager" : "lazy"} fetchPriority={hero ? "high" : "auto"}
    onError={() => setFailed(src)} /> : <span className="missing-art" aria-hidden="true">{name}</span>;
}

export function PreviewLink({ title, children, className }: { title: TitleSummary; children: ReactNode; className?: string }) {
  const tracking = useTracking();
  return <RouteLink className={className} aria-label={`Preview ${title.name}`} aria-haspopup="dialog"
    to={{ name: "title", mediaType: title.media_type, id: title.id }}
    onClick={event => {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      tracking.preview(title);
    }}>{children}</RouteLink>;
}

export function QueueButton({ title, primary = false }: { title: TitleSummary; primary?: boolean }) {
  const tracking = useTracking();
  const queued = !!tracking.item(title)?.queued_at;
  return <button type="button" className={primary ? "primary" : "secondary"} aria-pressed={queued}
    title={queued ? "Remove from Watchlist" : "Add to Watchlist"} disabled={tracking.pending(title) || tracking.loading}
    onClick={() => tracking.queue(title)}>{queued ? "✓ Saved" : "+ Watchlist"}</button>;
}

export function LogButton({ title, primary = false }: { title: TitleSummary; primary?: boolean }) {
  const tracking = useTracking();
  const replay = title.media_type === "movie" && !!tracking.item(title)?.plays;
  return <button type="button" className={primary ? "primary" : "secondary"} disabled={tracking.pending(title)}
    onClick={() => tracking.log(title)}>{replay ? "Log rewatch" : "Log watch"}</button>;
}

type CardStyle = "compact" | "art" | "label" | "watchlist" | "personal";

export default function MediaCard({ title, variant = "compact", selected, onSelect, priority, caption }: {
  title: TitleSummary; variant?: CardStyle; selected?: boolean; onSelect?: () => void; priority?: boolean; caption?: string;
}) {
  const tracking = useTracking();
  const entry = tracking.item(title);
  const score = entry?.rating ?? (variant === "personal" ? null : title.tmdb_vote_average);
  const year = formatYear(title.release_date);
  const image = <Poster name={title.name} posterPath={title.poster_path} size="w342" priority={priority} />;
  return <article className={`media-card media-${variant}`} aria-label={title.name}>
    <div className="media-cover">
      {onSelect ? <button type="button" className="cover-link select-cover" aria-pressed={selected}
        aria-label={`Select ${title.name}`} onClick={onSelect}>{image}<span aria-hidden="true">{selected ? "✓" : ""}</span></button>
        : <>
          <PreviewLink title={title} className="cover-link">{image}</PreviewLink>
          <div className="poster-tools">
            <strong title={title.name}>{title.name}</strong>
            <QueueButton title={title} primary />
            <LogButton title={title} />
            <button type="button" className="link-action" onClick={() => tracking.preview(title)}>More details ›</button>
          </div>
        </>}
    </div>
    {variant !== "art" && <div className="media-foot">
      {variant === "label" ? <div className="media-caption">
        <button className="plain-title" onClick={() => tracking.preview(title)}>{title.name}</button>
        <small>{[kind(title.media_type), year].filter(Boolean).join(" · ")}</small>
        {caption && <small className="credit-role" title={caption}>{caption}</small>}
      </div> : variant === "watchlist" ? <small>{kind(title.media_type)}</small>
        : score != null ? <Score value={score} source={entry?.rating != null ? "Your rating" : isDemo ? "Sample rating" : "TMDB rating"} />
        : <small>{variant === "personal" ? "Unrated" : year || kind(title.media_type)}</small>}
      {variant === "personal" && entry && entry.plays > 1 && <small>{entry.plays} plays</small>}
      {!onSelect && <MoreButton name={title.name} onClick={() => tracking.more(title)} />}
    </div>}
    {variant === "art" && <MoreButton name={title.name} onClick={() => tracking.more(title)} />}
  </article>;
}
