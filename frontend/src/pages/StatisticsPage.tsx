import { useRef, useState, type ReactNode } from "react";
import { useAppContext } from "../AppContext";
import { Artwork, PreviewLink, Score } from "../components/MediaCard";
import RouteLink from "../components/RouteLink";
import Skeleton from "../components/Skeleton";
import { usePage } from "../data/usePage";
import { periods, type Period, type Statistics, type TimePoint } from "../data/statistics";
import { episodeLabel, kind } from "../data/tracking";
import { ActorPortrait } from "../components/ActorPortrait";

function time(minutes: number) {
  return [minutes >= 60 && `${Math.floor(minutes / 60)} h`, (minutes % 60 > 0 || !minutes) && `${minutes % 60} min`]
    .filter(Boolean).join(" ");
}
function hours(minutes: number) {
  return minutes > 0 && minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 6) / 10} h`;
}
function day(iso: string) { return new Date(`${iso}T12:00:00`); }
function month(iso: string) { return day(iso).toLocaleDateString(undefined, { month: "short" }); }
function range({ period, first, today }: Statistics) {
  if (period === "all") return "All time";
  if (period === "year") return `January – ${month(today)}`;
  return `${month(first)} ${day(first).getDate()} – ${month(today)} ${day(today).getDate()}`;
}
function barLabel(start: string, data: Statistics) {
  if (data.period === "week") return day(start).toLocaleDateString(undefined, { weekday: "short" });
  if (data.period === "year") return month(start);
  if (data.period === "all") return start.slice(0, 4);
  const from = day(start).getDate();
  const through = Math.min(from + 6, day(data.today).getDate());
  return from === through ? String(from) : `${from}–${through}`;
}

type Bar = { label: string; value: number; text: string };
function Chart({ bars, label }: { bars: Bar[]; label: string }) {
  const max = Math.max(1, ...bars.map(item => item.value));
  return <div role="group" aria-label={label} className="stats-chart">
    {bars.map(bar => <div key={bar.label} className={bar.value === max ? "peak" : undefined}>
      <strong>{bar.text}</strong>
      <i aria-hidden="true" style={{ height: `${Math.max(1, bar.value * 82 / max)}px` }} />
      <span>{bar.label}</span>
    </div>)}
  </div>;
}

function Detail({ label, caption, children }: { label: string; caption: string; children: ReactNode }) {
  return <details className="analytics-panel">
    <summary><strong>{label}</strong><small>{caption}</small><i aria-hidden="true" /></summary>
    <div>{children}</div>
  </details>;
}

function DetailedStats({ data }: { data: Statistics }) {
  const { genres, actors, trend, rated, rating, distribution } = data;
  const total = data.movies + data.episodes;
  const current = trend.at(-1)?.minutes ?? 0;
  const difference = current - (trend.at(-2)?.minutes ?? 0);
  const genre = genres[0];
  return <>
    <Detail label="Viewing trends" caption="Last 4 months">
      <div className="analytics-insight">
        <strong>{time(current)}</strong>
        <p>{!difference ? "Your viewing time matches last month’s pace." :
          `You watched ${time(Math.abs(difference))} ${difference > 0 ? "more" : "less"} than at this point last month.`}</p>
      </div>
      <div>
        <div className="chart-heading"><h3>Hours watched</h3><small>Days 1–{day(data.today).getDate()}</small></div>
        <Chart label="Monthly viewing time" bars={trend.map(({ start, minutes }) =>
          ({ value: minutes, label: month(start), text: hours(minutes) }))} />
      </div>
    </Detail>
    <Detail label="Rating distribution" caption={`${rated} ratings`}>
      <div className="analytics-insight">
        <strong>{rating == null ? "Unrated" : `${rating.toFixed(1)} out of 10`}</strong>
        <p>You rated {rated} of {total} watches.</p>
      </div>
      {rated > 0 && <div>
        <div className="chart-heading"><h3>Ratings per score range</h3><small>{range(data)}</small></div>
        <Chart label="Ratings per score range" bars={distribution.map(({ from, count }) =>
          ({ label: `${from}–${from === 9.5 ? 10 : (from + .4).toFixed(1)}`, value: count, text: String(count) }))} />
      </div>}
    </Detail>
    <Detail label="Genre breakdown" caption={`${genres.length} genres`}>
      <div className="analytics-insight">
        <strong>{genre ? `${Math.round(genre.plays * 100 / total)}% ${genre.name.toLowerCase()}` : "No genres yet"}</strong>
        <p>Each viewing counts once under its title’s main genre.</p>
      </div>
      {!!genres.length && <table><thead><tr><th>Genre</th><th>Plays</th><th>Time</th><th>Avg.</th></tr></thead>
        <tbody>{genres.map(item => <tr key={item.name}>
          <td>{item.name}</td><td>{item.plays}</td><td>{time(item.minutes)}</td><td>{item.rating?.toFixed(1) ?? "—"}</td>
        </tr>)}</tbody></table>}
    </Detail>
    <Detail label="Most-watched actors" caption={`Top ${actors.length}`}>
      <div className="analytics-insight">
        <strong>{actors[0]?.name || "No cast data yet"}</strong>
        <p>Counts watches of movies and shows featuring each actor in the main cast. Series credits cover the show as a whole.</p>
      </div>
      <div className="stats-actors">{actors.map(actor => <RouteLink key={actor.id} to={{ name: "cast-crew", id: actor.id, role: "acting" }}>
        <ActorPortrait actor={actor} size="w185" />
        <div><strong>{actor.name}</strong><small>{actor.plays} {actor.plays === 1 ? "watch" : "watches"}</small></div>
      </RouteLink>)}</div>
    </Detail>
  </>;
}

function Summary({ data }: { data: Statistics }) {
  const { movies, episodes, minutes, rating, top, rewatches, genres, period } = data;
  const total = movies + episodes;
  const first = total - rewatches;
  const tiles = [[movies, "Movies"], [episodes, "Episodes"], [hours(minutes), "Watched"], [rating?.toFixed(1) ?? "—", "Avg. rating"]];
  const wide = tiles.some(([value]) => String(value).length > 6);
  return <>
    <div className={wide ? "stats-tiles wide" : "stats-tiles"}>
      {tiles.map(([value, label]) =>
        <div key={label}><strong>{value}</strong><span>{label}</span></div>)}
    </div>
    {total ? <>
      <div className="stats-panels">
        <section>
          <div className="chart-heading"><h2>Hours watched</h2><small>{range(data)}</small></div>
          <Chart label="Viewing time" bars={data.hours.map(({ minutes, start }: TimePoint) =>
            ({ label: barLabel(start, data), text: hours(minutes), value: minutes }))} />
        </section>
        <section className="genre-summary">
          <h2>Most watched genres</h2>
          {genres.slice(0, 4).map(genre => <div key={genre.name}>
            <span>{genre.name}</span><i style={{ width: `${genre.plays * 100 / genres[0].plays}%` }} /><strong>{genre.plays}</strong>
          </div>)}
        </section>
      </div>
      <div className="stats-panels secondary-stats">
        <section className="rewatch-stats">
          <h2>Rewatches</h2>
          <div aria-hidden="true" className="watch-ratio"><i style={{ flex: first }} /><i style={{ flex: rewatches }} /></div>
          <div className="ratio-labels"><span>{first} first {first === 1 ? "watch" : "watches"}</span>
            <span>{rewatches} {rewatches === 1 ? "rewatch" : "rewatches"}</span></div>
        </section>
        {top ? <PreviewLink className="top-rated" title={{ ...top, overview: "", name: top.name || kind(top.media_type) }}>
          <Artwork hero name={top.name || ""} src={top.backdrop_path || top.poster_path} />
          <span className="kicker">Top rated {period === "all" ? "of all time" : periods[period].toLowerCase()}</span>
          <strong>{top.name || kind(top.media_type)}{top.season_number != null && top.episode_number != null &&
            ` · ${episodeLabel(top.season_number, top.episode_number)}`}</strong>
          <span><Score value={top.rating} /> Your rating</span>
        </PreviewLink> : <section><h2>Top rated</h2><p className="muted">Rate a watch to see it here.</p></section>}
      </div>
    </> : <p className="quiet-state">No watches in this period.
      <RouteLink className="link-action" to={{ name: "library", status: "watched", timeline: true }}>View full history</RouteLink>
    </p>}
    {!!(data.unknown_dates || data.unknown_runtimes) && <p className="muted stats-footnote">
      {data.unknown_dates > 0 && `${data.unknown_dates} undated ${data.unknown_dates === 1 ? "watch appears" : "watches appear"} only in all-time totals. `}
      {data.unknown_runtimes > 0 && `Viewing time excludes ${data.unknown_runtimes} ${data.unknown_runtimes === 1 ? "watch" : "watches"} without a runtime.`}
    </p>}
  </>;
}

export default function StatisticsPage() {
  const { caches } = useAppContext();
  const [period, setPeriod] = useState<Period>("month");
  const { data, error, retry, loading } = usePage(caches.tracking?.stats(period), caches.statsVersion);
  const details = useRef<HTMLDivElement>(null);
  return <section className="personal-page statistics">
    <div className="browse-toolbar">
      <RouteLink className="link-action" to={{ name: "library" }}>‹&nbsp; Back to Library</RouteLink>
      <button className="link-action" disabled={!data} onClick={() => {
        const first = details.current?.querySelector("details");
        if (!first) return;
        first.open = true;
        first.querySelector("summary")?.focus({ preventScroll: true });
        first.scrollIntoView({ block: "start" });
      }}>View details&nbsp; ↓</button>
    </div>
    <div className="personal-heading">
      <h1>Statistics</h1>
      <select className="field-control" aria-label="Statistics period" value={period}
        onChange={event => setPeriod(event.target.value as Period)}>
        {Object.entries(periods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {loading && <Skeleton label="Loading statistics…" variant="rows" count={4} />}
    {error && <p className="quiet-state" role="alert">Couldn’t load statistics.
      <button className="link-action" onClick={retry}>Retry</button></p>}
    {data && <><Summary data={data} /><div className="analytics" ref={details}><DetailedStats data={data} /></div></>}
  </section>;
}
