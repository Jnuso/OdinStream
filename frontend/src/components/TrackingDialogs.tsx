import { useState, type ReactNode } from "react";
import { titleMeta } from "../data/titleMeta";
import { isDemo } from "../data/demoMode";
import { type TitleSummary } from "../data/social";
import { calendarDay } from "../data/episodes";
import { episodeLabel, type Play, type WatchChanges } from "../data/tracking";
import { ActorPortrait } from "./ActorPortrait";
import { useTitleDetails } from "../pages/useTitlePageData";
import { useTracking, type TrackingDialog } from "./TrackingContext";
import { Artwork, LogButton, QueueButton, Score } from "./MediaCard";
import EpisodeGuide from "./EpisodeGuide";
import BatchLog from "./BatchLog";
import RatingField from "./RatingField";
import Modal from "./Modal";
import RouteLink from "./RouteLink";
import Skeleton from "./Skeleton";

export function Why({ text }: { text?: string }) {
  return text ? <section className="why-pick"><h3>Why this?</h3><p>{text}</p></section> : null;
}

function Preview({ title, episodes }: { title: TitleSummary; episodes: boolean }) {
  const { detail, detailError, notFound, retryDetails } = useTitleDetails(title);
  const tracking = useTracking();
  const entry = tracking.item(title);
  const current = detail ?? title;
  const cast = detail?.cast?.slice(0, 4);
  const isTV = title.media_type === "tv";
  const providers = detail?.availability?.flatrate ?? [];
  return <>
    <div className="preview-hero">
      <Artwork src={current.backdrop_path || title.backdrop_path || title.poster_path} name={current.name} priority />
      <div>
        <span className="kicker">{episodes ? "Log an episode" : "Quick preview"}</span>
        <h2>{current.name}</h2>
        <p>{titleMeta(current, detail)}</p>
      </div>
    </div>
    <div className="preview-body">
      {(detailError || notFound) && <p role="alert">{detailError || "This title is unavailable."}{" "}
        {!notFound && <button className="link-action" onClick={retryDetails}>Retry</button>}</p>}
      {episodes ? detail ? <EpisodeGuide show={detail} /> : !detailError && !notFound && <Skeleton label="Loading episodes…" variant="episodes" />
        : <>
          {(entry?.rating != null || current.tmdb_vote_average != null) && <div className="preview-scores">
            {entry?.rating != null && <span><Score value={entry.rating} /> {isTV && entry.rating_source === "private"
              ? "Episode average" : "Your rating"}</span>}
            {current.tmdb_vote_average != null && <span>{isDemo ? "Sample" : "TMDB"} {current.tmdb_vote_average.toFixed(1)} / 10</span>}
          </div>}
          {current.overview && <p className="preview-overview">{current.overview}</p>}
          <Why text={title.why || tracking.why(title)} />
          {!!cast?.length && <section className="preview-cast">
            <h3>Cast</h3>
            <div>{cast.map(person => <RouteLink key={person.id} to={{ name: "cast-crew", id: person.id, role: "acting" }}>
              <ActorPortrait actor={person} size="w185" />{person.name}
            </RouteLink>)}</div>
          </section>}
          {!detail && !detailError && !notFound && <Skeleton label="Loading details…" variant="rows" count={1} waking />}
          {!!providers.length && <p className="muted">On {providers.slice(0, 3).join(", ")}</p>}
          <div className="preview-controls">
            <RouteLink className="primary" to={{ name: "title", mediaType: title.media_type, id: title.id }}>
              Full {isTV ? "show" : "movie"} page <span aria-hidden="true">›</span>
            </RouteLink>
            <QueueButton title={title} />
            <LogButton title={title} />
          </div>
        </>}
    </div>
  </>;
}

function QuickActions({ title }: { title: TitleSummary }) {
  const tracking = useTracking();
  const item = tracking.item(title);
  return <div className="quick-actions">
    <h2>{title.name}</h2>
    <QueueButton title={title} primary />
    <LogButton title={title} />
    <button className="secondary" onClick={() => tracking.favorite(title)} disabled={tracking.pending(title) || tracking.loading}>
      {item?.favorite_at ? "Remove from Favorites" : "Add to Favorites"}
    </button>
    {(item?.status === "watching" || item?.status === "completed" && item.episode_number != null) &&
      <button className="secondary" onClick={() => tracking.hide(title)}
      disabled={tracking.pending(title)}>Remove from Continue watching</button>}
    {!!item?.plays && <RouteLink className="link-action"
      to={{ name: "library", status: "watched", timeline: true, media: title.media_type, q: title.name }}>Viewing history</RouteLink>}
    <button className="link-action" onClick={() => tracking.preview(title)}>More details ›</button>
  </div>;
}

function WatchEditor({ title, play, view }: { title: TitleSummary; play: Play; view: "saved" | "edit" | "delete" }) {
  const tracking = useTracking();
  const busy = tracking.pending(title);
  const [score, setScore] = useState(play.rating?.toString() ?? "");
  const [note, setNote] = useState(play.note ?? "");
  const initialDay = play.watched_at ? calendarDay(new Date(play.watched_at)) : "";
  const [day, setDay] = useState(initialDay);
  const saved = view === "saved";
  const [changeDate, setChangeDate] = useState(!saved);
  const label = play.season_number != null && play.episode_number != null ?
    `${title.name} · ${episodeLabel(play.season_number, play.episode_number)}` : title.name;
  if (view === "delete") return <div className="quick-actions">
    <h2>Remove this watch?</h2>
    <p>This removes one viewing of {label}, including its rating and note.</p>
    <button className="primary" disabled={busy} onClick={() => tracking.remove(title, play, false)}>Remove watch</button>
    <button className="secondary" disabled={busy} onClick={() => tracking.edit(title, play)}>Cancel</button>
  </div>;
  return <form className="watch-editor" onSubmit={event => {
    event.preventDefault();
    const changes: WatchChanges = {};
    if ((score ? Number(score) : null) !== play.rating) changes.rating = score ? Number(score) : null;
    if ((note.trim() || null) !== play.note) changes.note = note.trim() || null;
    if (day !== initialDay) changes.watched_at = !day ? null : day === calendarDay()
      ? new Date().toISOString() : new Date(`${day}T12:00:00`).toISOString();
    if (Object.keys(changes).length) tracking.save(title, play, changes);
    else tracking.open(null);
  }}>
    <div>
      <p className="kicker">{saved ? "✓ Watch logged" : "Edit watch"}</p>
      <h2>{title.name}</h2>
      {play.season_number != null && play.episode_number != null &&
        <p className="watch-meta">{[episodeLabel(play.season_number, play.episode_number),
          play.episode_name, play.minutes ? `${play.minutes} min` : ""].filter(Boolean).join("  ·  ")}</p>}
      <p className="muted">{saved ? "Saved. Ratings and notes are optional and private." : "Only you can see these details."}</p>
    </div>
    <RatingField label={title.media_type === "tv" ? "Episode rating" : "Movie rating"}
      value={score} disabled={busy} onChange={setScore} />
    <label>Private note
      <textarea className="field-control" maxLength={2000} rows={3} value={note}
        onChange={event => setNote(event.target.value)} placeholder="What did you think?" />
    </label>
    {changeDate ? <div className="watch-date">
      <label>Watch date
        <input className="field-control" type="date" max={calendarDay()} value={day}
          onChange={event => setDay(event.target.value)} />
      </label>
      <button type="button" className="link-action" onClick={() => setDay(day ? "" : calendarDay())}>
        {day ? "Set date to unknown" : "Use today"}
      </button>
    </div> : <div className="editor-actions">
      <span className="muted">{!day ? "Watch date unknown" : day === calendarDay() ? "Watched today" : `Watched ${day}`}</span>
      <button type="button" className="link-action" onClick={() => setChangeDate(true)}>Change date</button>
    </div>}
    <div className="editor-actions">
      {saved ? <button className="link-action" type="button" disabled={busy} onClick={() => tracking.remove(title, play, true)}>Undo watch</button>
        : <button className="link-action remove-action" type="button" onClick={() => tracking.open({ view: "delete", title, play })}>Remove watch</button>}
      <button className="primary" disabled={busy}>{busy ? "Saving…" : saved && score === (play.rating?.toString() ?? "") && note === (play.note ?? "") && day === initialDay ? "Done" : "Save details"}</button>
    </div>
  </form>;
}

function RateTitle({ title }: { title: TitleSummary }) {
  const tracking = useTracking();
  const entry = tracking.item(title);
  const series = title.media_type === "tv";
  const hasRating = entry?.rating_source === (series ? "show" : "private");
  const [score, setScore] = useState(hasRating ? String(entry.rating) : "");
  const busy = tracking.pending(title) || tracking.loading;
  const firstWatch = !series && !entry?.last_id;
  return <form className="watch-editor" onSubmit={event => {
    event.preventDefault();
    if (score && !busy) tracking.rate(title, Number(score));
  }}>
    <div>
      <p className="kicker">Private rating</p>
      <h2>{title.name}</h2>
      {series && entry?.episode_average != null && <p className="muted">
        Episode average · {entry.episode_average.toFixed(1)} out of 10 from {entry.rated_episodes} rated {entry.rated_episodes === 1 ? "episode" : "episodes"}
      </p>}
      <p className="muted">{series ? "Your show rating takes priority. Your episode ratings and progress stay the same."
        : firstWatch ? "Rating this movie adds one watch with an unknown date. You can change the date afterward."
        : "Updating this rating won’t add another watch."}</p>
    </div>
    <RatingField label={series ? "Show rating" : "Movie rating"} required disabled={busy}
      value={score} onChange={setScore} />
    <div className="editor-actions">
      {hasRating && <button type="button" className="link-action" disabled={busy}
        onClick={() => tracking.rate(title, null)}>Remove rating</button>}
      <button className="primary" disabled={busy}>{firstWatch ? "Rate & log watch" : "Save rating"}</button>
    </div>
  </form>;
}

export default function TrackingDialogs({ dialog, feedback }: { dialog: TrackingDialog; feedback?: ReactNode }) {
  const tracking = useTracking();
  const preview = dialog.view === "preview" || dialog.view === "episodes";
  const labels = { preview: "Quick preview", episodes: "Log an episode", actions: "Quick actions", rate: "Rate title",
    select: "Select episodes", batch: "Episodes logged", edit: "Edit watch", saved: "Watch logged", delete: "Remove watch" };
  return <Modal className={`tracking-dialog ${preview ? "preview-dialog" : ""}`}
    label={labels[dialog.view]} onClose={() => tracking.open(null)}>
    {preview ? <Preview title={dialog.title} episodes={dialog.view === "episodes"} />
      : dialog.view === "select" || dialog.view === "batch" ? <BatchLog dialog={dialog} />
      : dialog.view === "rate" ? <RateTitle title={dialog.title} />
      : "play" in dialog ? <WatchEditor title={dialog.title} play={dialog.play} view={dialog.view} />
      : <QuickActions title={dialog.title} />}
    {feedback}
  </Modal>;
}
