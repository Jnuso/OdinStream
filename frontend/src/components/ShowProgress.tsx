import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { api } from "../data/api";
import Skeleton from "./Skeleton";
import { cachedCatalog } from "../data/catalogCache";

type Watched = { season_number: number; episode_number: number };
type Episode = { still_path?: string | null; episode_number: number; name: string; air_date?: string | null };
type Season = { season_number: number; name: string; episode_count: number };
type Progress = { items: Watched[]; last_watched: Watched | null };
type Entry = { id: string; tmdb_id: number; status?: string; title?: { seasons: Season[]; series_status?: string } };
type Next = { stillPath?: string | null; label: string; detail: string; progress?: Progress; target?: Watched; season?: number; retry?: boolean };

export default function ShowProgress({ entry, token, expanded, onActivityChange, onStatusSaved, renderRow, renderPanel,
  showNext = true, quickMark = false, quickFallback, libraryRow = false, version = 0 }: {
  entry: Entry; token: string; expanded: boolean; onActivityChange?: () => void;
  onStatusSaved?: (status: "watching" | "completed") => void;
  renderRow?: (nextEpisode?: ReactNode, quickAction?: ReactNode, stillPath?: string | null) => ReactNode;
  renderPanel?: (panel: ReactNode) => ReactNode;
  showNext?: boolean;
  quickMark?: boolean;
  quickFallback?: RefObject<HTMLElement | null>;
  libraryRow?: boolean;
  version?: number;
}) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  const [error, setError] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState<Next | null>(null);
  const [nextAttempt, setNextAttempt] = useState(0);
  const [quickNotice, setQuickNotice] = useState("");
  const mounted = useRef(true);
  const pending = useRef(false);
  const quickButton = useRef<HTMLButtonElement>(null);
  const seasonRequest = useRef(0);
  const getEpisodes = useCallback((number: number) => {
    return cachedCatalog<{ episodes: Episode[] }>(`/api/catalog/tv/${entry.tmdb_id}/seasons/${number}`)
      .then(data => {
        if (!Array.isArray(data.episodes)) throw new Error("Episode information is unavailable.");
        return data.episodes;
      });
  }, [entry.tmdb_id]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    const controller = new AbortController();
    api<Progress>(`/api/me/saved-titles/${entry.id}/episodes`, token, { signal: controller.signal })
      .then(data => { if (active) { setProgress(data); setReadFailed(false); } })
      .catch(() => { if (active) { setReadFailed(true); setNext({ label: "Next episode unavailable", detail: "Episode progress could not be loaded." }); } });
    return () => { active = false; mounted.current = false; controller.abort(); };
  }, [entry.id, token, version, readAttempt]);

  useEffect(() => {
    if (!progress || busy || readFailed) return;
    let active = true;
    const publishNext = (value: Next) => {
      if (!value.target && quickButton.current === document.activeElement) quickFallback?.current?.focus();
      setNext(value);
    };
    const last = progress.last_watched;
    const prefix = last ? `Last watched: S${last.season_number} E${last.episode_number}. ` : "";
    const seasons = entry.title?.seasons ?? [];
    const unavailable = (reason: string, retry = false) => {
      if (active) publishNext({ label: "Next episode unavailable", detail: prefix + reason, retry });
    };
    if (progress.items.length && !last) {
      unavailable("Last watched episode is unavailable.");
      return;
    }
    if (!seasons.length || (last && !seasons.some(item => item.season_number === last.season_number))) {
      unavailable("Next episode unavailable because season metadata is missing.");
      return;
    }
    // New viewers start with the main seasons; an explicit saved special still resumes season zero.
    const start = last?.season_number ?? (seasons.some(item => item.season_number > 0) ? 1 : 0);
    const candidates = seasons.filter(item => Number.isInteger(item.season_number) && item.season_number >= start)
      .sort((a, b) => a.season_number - b.season_number);
    const markedEpisodes = new Set(progress.items.map(item => `${item.season_number}:${item.episode_number}`));
    void (async () => {
      try {
        for (const item of candidates) {
          const data = await getEpisodes(item.season_number).catch(() => null);
          if (!active) return;
          if (!data) {
            unavailable("Couldn’t load episode information.", true);
            return;
          }
          if (!data.length || data.some(ep => !Number.isInteger(ep.episode_number) || ep.episode_number <= 0)) throw new Error("Missing episode metadata");
          if (last && item.season_number === last.season_number && !data.some(ep => ep.episode_number === last.episode_number)) throw new Error("Missing last watched episode");
          const following = [...data].sort((a, b) => a.episode_number - b.episode_number)
            .find(ep => (!last || item.season_number > last.season_number || ep.episode_number > last.episode_number)
              && (!quickMark || !markedEpisodes.has(`${item.season_number}:${ep.episode_number}`)));
          if (following) {
            const label = `Next: S${item.season_number} E${following.episode_number}${following.name ? ` · ${following.name}` : ""}`;
            const target = { season_number: item.season_number, episode_number: following.episode_number };
            const today = new Date().toLocaleDateString("sv-SE");
            const canMark = !following.air_date || following.air_date <= today;
            publishNext({ label, stillPath: following.still_path, detail: prefix + label, progress, season: item.season_number, target: canMark ? target : undefined });
            return;
          }
        }
        if (active) publishNext({ label: "No next episode listed", detail: prefix + (quickMark
          ? "No following unwatched episode is currently listed." : "No following episode is currently listed.") });
      } catch { unavailable("Next episode is unavailable while episode metadata is missing."); }
    })();
    return () => { active = false; };
  }, [progress, busy, readFailed, entry.title, getEpisodes, quickMark, quickFallback, nextAttempt]);

  async function openSeason(number: number) {
    if (busy || (season === number && episodes !== null)) return;
    const request = ++seasonRequest.current;
    setSeason(number); setError(""); setEpisodes(null); setLoading(true);
    try {
      const data = await getEpisodes(number);
      if (mounted.current && request === seasonRequest.current) setEpisodes(data);
    } catch (err) {
      if (mounted.current && request === seasonRequest.current) setError(err instanceof Error ? err.message : "Could not load episodes.");
    } finally { if (mounted.current && request === seasonRequest.current) setLoading(false); }
  }

  async function change(method: "PUT" | "DELETE", episode?: number, targetSeason = season, fromCard = false) {
    if (targetSeason === null || !progress || pending.current || readFailed) return;
    pending.current = true;
    const previous = progress;
    let saved = false;
    setBusy(true); setError(""); setQuickNotice("");
    const numbers = episode === undefined ? (episodes ?? []).map(ep => ep.episode_number) : [episode];
    setProgress({ ...progress, items: method === "PUT"
      ? [...progress.items.filter(item => item.season_number !== targetSeason || !numbers.includes(item.episode_number)), ...numbers.map(episode_number => ({ season_number: targetSeason, episode_number }))]
      : progress.items.filter(item => item.season_number !== targetSeason || (episode !== undefined && item.episode_number !== episode)) });
    try {
      const path = `/api/me/saved-titles/${entry.id}/seasons/${targetSeason}/episodes${episode === undefined ? "" : `/${episode}`}`;
      await api(path, token, { method });
      saved = true;
      if (!mounted.current) return;
      if (fromCard && mounted.current) setQuickNotice(`Marked S${targetSeason} E${episode} watched.`);
      const data = await api<Progress>(`/api/me/saved-titles/${entry.id}/episodes`, token);
      if (mounted.current) setProgress(data);
      if (method === "PUT" && ["watchlist", "watching", "paused", "dropped"].includes(entry.status ?? "")) {
        const regularSeasons = entry.title?.seasons.filter(item => item.season_number > 0) ?? [];
        const finished = ["Ended", "Canceled"].includes(entry.title?.series_status ?? "") &&
          regularSeasons.length > 0 && regularSeasons.every(item => item.episode_count > 0 &&
            new Set(data.items.filter(watched => watched.season_number === item.season_number &&
              watched.episode_number <= item.episode_count).map(watched => watched.episode_number)).size === item.episode_count);
        const status = finished ? "completed" : "watching";
        if (entry.status !== status) {
          try {
            await api(`/api/me/saved-titles/${entry.id}`, token, { method: "PATCH", body: JSON.stringify({ status }) });
            if (mounted.current) onStatusSaved?.(status);
          } catch {
            if (mounted.current) setError("Episode saved. Couldn’t update the show’s status.");
          }
        }
      }
    } catch (err) {
      if (mounted.current) {
        if (saved) {
          if (quickButton.current === document.activeElement) quickFallback?.current?.focus();
          setReadFailed(true);
          setNext({ label: "Next episode unavailable", detail: "Episode progress could not be refreshed." });
        } else {
          setProgress(previous);
          setError(err instanceof Error ? err.message : "Could not update progress.");
        }
      }
    } finally {
      pending.current = false;
      if (saved) onActivityChange?.();
      if (mounted.current) setBusy(false);
    }
  }

  const seasons = entry.title?.seasons ?? [];
  const watched = progress?.items ?? [];
  const missingSeasons = [...new Set(watched.map(item => item.season_number))]
    .filter(number => !seasons.some(item => item.season_number === number))
    .map(number => ({ season_number: number, name: `Season ${number} (saved progress)`, episode_count: 0 }));
  const availableSeasons = [...seasons, ...missingSeasons].sort((a, b) => a.season_number - b.season_number);
  const watchedNumbers = new Set(watched.filter(item => item.season_number === season).map(item => item.episode_number));
  const availableEpisodes = new Map((episodes ?? []).map(ep => [ep.episode_number, { ...ep, missing: false }]));
  for (const number of watchedNumbers) {
    if (!availableEpisodes.has(number)) availableEpisodes.set(number, { episode_number: number, name: "", missing: true });
  }
  const orderedEpisodes = [...availableEpisodes.values()].sort((a, b) => a.episode_number - b.episode_number);

  if (entry.status === "completed" && !expanded && !renderRow) return null;

  const nextSeason = next?.progress === progress && next?.season !== undefined
    ? seasons.find(item => item.season_number === next.season) : undefined;
  const seasonWatched = nextSeason ? watched.filter(item => item.season_number === nextSeason.season_number).length : 0;
  const nextEpisode = showNext && entry.status !== "completed"
    ? <>
        <span className="library-next">{next?.label ?? <span className="next-placeholder" aria-label="Finding next episode" />}</span>
        {(libraryRow || quickMark) && nextSeason && nextSeason.episode_count > 0 && <span className="library-season-progress">
          <progress aria-label={`Season ${nextSeason.season_number} episodes watched`}
            value={Math.min(seasonWatched, nextSeason.episode_count)} max={nextSeason.episode_count} />
          <small>Season {nextSeason.season_number}, {seasonWatched} of {nextSeason.episode_count} watched</small>
        </span>}
      </>
    : undefined;
  const target = next?.target;
  const retryNext = !readFailed && next?.retry && <button type="button" className="secondary"
    onClick={() => { setNext(null); setNextAttempt(value => value + 1); }}>Retry next episode</button>;
  const retryProgress = readFailed && <div>
    <p className="form-error" role="alert">Couldn’t load updated episode progress.</p>
    <button type="button" className="secondary" onClick={() => { setReadFailed(false); setProgress(null); setReadAttempt(value => value + 1); }}>Retry progress</button>
  </div>;
  const quickAction = quickMark && <>
    {(target || busy) && <button ref={quickButton} type="button" className={`${libraryRow ? "primary" : "secondary"} continue-quick-mark`}
      aria-disabled={busy || readFailed || next?.progress !== progress}
      onClick={() => {
        if (target && next?.progress === progress) void change("PUT", target.episode_number, target.season_number, true);
      }}>
      {libraryRow ? "Mark watched" : "Mark next episode watched"}
    </button>}
    {quickNotice && <p role="status" className="muted">{quickNotice}</p>}
    {!expanded && error && <p role="alert" className="form-error">{error}</p>}
    {!expanded && retryProgress}
    {!expanded && retryNext}
  </>;
  const panel = expanded && <div className="episode-progress" aria-busy={busy}>
      {libraryRow && <h3>Episode progress</h3>}
      {progress && <p>{watched.length} episode{watched.length === 1 ? "" : "s"} marked watched. {next?.detail}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {retryProgress}
      {retryNext}
      {!seasons.length && <p className="muted">Season information is unavailable. Your saved progress is intact.</p>}
      {availableSeasons.map(item => <button className="secondary" key={item.season_number} disabled={busy} aria-pressed={season === item.season_number} onClick={() => void openSeason(item.season_number)}>{item.name || `Season ${item.season_number}`}</button>)}
      {loading && <Skeleton label="Loading episodes…" variant="episodes" />}
      {season !== null && <div>
        {episodes && <><p>Season {season} · {episodes.filter(ep => watchedNumbers.has(ep.episode_number)).length} of {episodes.length} listed episodes watched</p>
          <button className="secondary" disabled={busy || readFailed || !progress || !episodes.length} onClick={() => void change("PUT")}>Mark season watched</button></>}
        <button className="secondary" disabled={busy || readFailed || !progress} onClick={() => void change("DELETE")}>Unmark season {season}</button>
        {orderedEpisodes.length > 0 ? <ol>{orderedEpisodes.map(ep => {
          const selected = watchedNumbers.has(ep.episode_number);
          return <li key={ep.episode_number}><label><input type="checkbox" checked={selected} disabled={!progress || readFailed} aria-disabled={busy} onChange={() => { if (!busy) void change(selected ? "DELETE" : "PUT", ep.episode_number); }} /> {ep.name || `Episode ${ep.episode_number}`} (E{ep.episode_number}){ep.missing && " · saved progress, details unavailable"}</label></li>;
        })}</ol> : episodes && <p>No episode information available.</p>}
      </div>}
    </div>;
  return <>
    {renderRow ? renderRow(nextEpisode, quickAction, nextSeason ? next?.stillPath : null) : nextEpisode}
    {expanded && (renderPanel ? renderPanel(panel) : panel)}
  </>;
}
