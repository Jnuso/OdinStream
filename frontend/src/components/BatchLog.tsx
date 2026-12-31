import { useRef, useState } from "react";
import { calendarDay } from "../data/episodes";
import { episodeLabel } from "../data/tracking";
import { useTracking, type TrackingDialog } from "./TrackingContext";

type Selection = Extract<TrackingDialog, { view: "select" }>;
type Receipt = Extract<TrackingDialog, { view: "batch" }>;

const limit = 100;
const count = (n: number) => `${n} episode${n === 1 ? "" : "s"}`;

export default function BatchLog({ dialog }: { dialog: Selection | Receipt }) {
  const tracking = useTracking();
  const { title } = dialog;
  const busy = tracking.pending(title);
  if (dialog.view === "select") return <SelectEpisodes {...dialog} />;
  const { batch } = dialog;
  return <div className="watch-editor batch-receipt">
    <p className="kicker">✓ {count(batch.episodes.length)} logged</p>
    <h2>{title.name}</h2>
    <p>Season {batch.season_number} · {batch.episodes.map(row => `E${row.episode_number}`).join(", ")}</p>
    <p className="muted">Each episode has its own history entry. Add a rating or a private note there whenever you like.</p>
    <div className="editor-actions">
      <button className="link-action" disabled={busy} onClick={() => tracking.logBatch(title, batch, true)}>Undo</button>
      <button className="primary" onClick={() => tracking.open(null)}>Done</button>
    </div>
  </div>;
}

function SelectEpisodes({ title, season, episodes, watched }: Selection) {
  const tracking = useTracking();
  const busy = tracking.pending(title);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [day, setDay] = useState(calendarDay);
  // Keep the same IDs on retry, including a repeat click after a lost response.
  const ids = useRef(new Map<number, string>());
  const seen = (n: number) => watched.has(episodeLabel(season, n));
  const unwatched = episodes.map(e => e.episode_number).filter(n => !seen(n));
  const repeats = [...chosen].filter(seen).length;
  return <form className="watch-editor batch-editor" onSubmit={event => {
    event.preventDefault();
    if (!chosen.size || busy) return;
    const rows = [...chosen].sort((a, b) => a - b).map(number => {
      const id = ids.current.get(number) ?? crypto.randomUUID();
      ids.current.set(number, id);
      return { episode_number: number, id };
    });
    tracking.logBatch(title, { tmdb_id: title.id, season_number: season, episodes: rows,
      ...(day === calendarDay() ? {} : { watched_at: day ? new Date(`${day}T12:00:00`).toISOString() : null }) });
  }}>
    <div>
      <p className="kicker">Season {season} · {title.name}</p>
      <h2>Select episodes</h2>
      <div className="episode-tools">
        {unwatched.length > 0 && <button type="button" className="link-action" disabled={busy}
          onClick={() => setChosen(new Set(unwatched.slice(0, limit)))}>
          {unwatched.length > limit ? `First ${limit} unwatched` : "Select unwatched"}</button>}
        <button type="button" className="link-action" disabled={busy || !chosen.size}
          onClick={() => setChosen(new Set())}>Clear</button>
      </div>
    </div>
    <div className="batch-list">
      {episodes.map(row => {
        const n = row.episode_number;
        const picked = chosen.has(n);
        return <label key={n}>
          <input type="checkbox" checked={picked} disabled={busy || !picked && chosen.size >= limit}
            onChange={() => {
              const next = new Set(chosen);
              if (picked) next.delete(n);
              else next.add(n);
              setChosen(next);
            }} />
          <span>E{n} · {row.name || `Episode ${n}`}</span>
          {seen(n) && <small>{picked ? "Rewatch" : "Watched"}</small>}
        </label>;
      })}
    </div>
    <div className="watch-date">
      <label>Watch date
        <input className="field-control" type="date" value={day} max={calendarDay()} disabled={busy}
          onChange={event => setDay(event.target.value)} />
      </label>
      <button type="button" className="link-action" disabled={busy} onClick={() => setDay(day ? "" : calendarDay())}>
        {day ? "Set date to unknown" : "Use today"}
      </button>
    </div>
    <div className="editor-actions">
      <span className="muted" aria-live="polite">{repeats ? `${repeats} rewatch${repeats === 1 ? "" : "es"}` :
        chosen.size >= limit ? "100 selected" : " "}</span>
      <button className="primary" disabled={busy || !chosen.size}>{busy ? "Saving…" : `Log ${count(chosen.size)}`}</button>
    </div>
  </form>;
}
