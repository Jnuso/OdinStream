import { useState } from "react";
import { useAppContext } from "../AppContext";
import { usePage } from "../data/usePage";
import { asTitle, episodeLabel, titleKey, type Play, type TimelineQuery } from "../data/tracking";
import { calendarDay } from "../data/episodes";
import { Artwork, MoreButton, PreviewLink, Score } from "./MediaCard";
import { useTracking } from "./TrackingContext";
import Skeleton from "./Skeleton";

function watchDate(timestamp: string, today = new Date()) {
  const date = new Date(timestamp);
  if (calendarDay(date) === calendarDay(today)) return "Today";
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (calendarDay(date) === calendarDay(yesterday)) return "Yesterday";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric",
    year: date.getFullYear() !== today.getFullYear() ? "numeric" : undefined });
}

export function TimelineRows({ plays, selection, toggle }: {
  plays: Play[]; selection?: Set<string>; toggle?: (key: string) => void;
}) {
  const tracking = useTracking();
  return <ol className="timeline-rows">{plays.map(play => {
    const basic = asTitle(play);
    const record = tracking.item(basic);
    const title = record ? asTitle(record) : basic;
    const key = titleKey(title);
    const caption = [play.season_number != null && play.episode_number != null
      ? episodeLabel(play.season_number, play.episode_number) : "Movie",
      play.episode_name, play.rewatch && "Rewatch"].filter(Boolean).join("   ·   ");
    const date = play.watched_at ? watchDate(play.watched_at)
      : `Added ${watchDate(play.logged_at)} · Watch date unknown`;
    return <li key={play.id}>
      <PreviewLink className="timeline-title" title={title}>
        <div className="timeline-art"><Artwork src={play.still_path || title.backdrop_path || title.poster_path} name={title.name} /></div>
        <div><strong>{title.name}</strong><small title={caption}>{caption}</small></div>
      </PreviewLink>
      <time dateTime={play.watched_at || undefined}>{date}</time>
      <button className="edit-score" aria-label={`${play.rating == null ? "Rate" : "Edit rating for"} ${title.name} · ${caption}`}
        onClick={() => tracking.edit(title, play)}>{play.rating != null ? <Score value={play.rating} /> : "Rate"}</button>
      {selection && toggle ? <input type="checkbox" checked={selection.has(key)} onChange={() => toggle(key)}
        aria-label={`Select ${title.name}`} /> :
        <MoreButton name={`${title.name} · ${caption}`} onClick={() => tracking.edit(title, play)} />}
    </li>;
  })}</ol>;
}

export default function Timeline({ query, selection, toggle }: {
  query: TimelineQuery; selection?: Set<string>; toggle?: (key: string) => void;
}) {
  const { caches } = useAppContext();
  const [earlier, setEarlier] = useState<Play[]>([]);
  const [offset, setOffset] = useState(0);
  const { data, error, retry, loading } = usePage(caches.tracking?.timeline(query, offset), caches.statsVersion);
  const items = [...earlier, ...(data?.items ?? [])];
  return <div>
    {items.length > 0 && <TimelineRows plays={items} selection={selection} toggle={toggle} />}
    {loading && <Skeleton label="Loading viewing history…" variant="rows" count={3} />}
    {error && <p className="quiet-state" role="alert">Couldn’t load viewing history.
      <button className="link-action" onClick={retry}>Retry</button></p>}
    {data && !items.length && <p className="quiet-state">{query.q || query.media ? "No watches match these filters."
      : "Movies and episodes you log will appear here."}</p>}
    {!query.limit && data?.next_offset != null && <button className="secondary load-next" onClick={() => {
      setEarlier(items); setOffset(data.next_offset!);
    }}>Show more watches</button>}
  </div>;
}
