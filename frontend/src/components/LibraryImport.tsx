import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../data/api";
import { createImportRequester, IMPORT_BATCH_SIZE, matchQuery } from "../data/libraryImport";
import type { Candidate, ImportReceipt, MatchMovie, MovieMatch, SaveMovie } from "../data/libraryImport";
import type { SkippedMovie, SourceMovie } from "../data/letterboxd";
import type { TraktTvRow } from "../data/trakt";
import { viewingStatusLabels } from "../data/libraryCache";
import Modal from "./Modal";
import "./LibraryImport.css";

type ImportItem = { source: SourceMovie; query: MatchMovie | null; match?: MovieMatch; chosen?: Candidate };
type SaveProgress = { rows: SaveMovie[]; done: number; inserted: number; existing: number; unavailable: number[];
  tvRows: TraktTvRow[]; tvDone: number; showsAdded: number; episodesAdded: number; tvUnavailable: number };
const REVIEW_PAGE_SIZE = 20;

function candidateLabel(candidate: Candidate) {
  return `${candidate.name} (${candidate.year ?? "year unknown"})`;
}

function selectedMovie(item: ImportItem) {
  return item.match?.state === "matched" ? item.match.candidates[0] : item.chosen;
}

function filmsToSave(items: ImportItem[]): SaveMovie[] {
  const rows = new Map<number, SaveMovie>();
  for (const item of items) {
    const candidate = selectedMovie(item);
    if (!candidate) continue;
    const { tmdb_id } = candidate;
    const { status } = item.source;
    if (!rows.has(tmdb_id) || status === "watched") rows.set(tmdb_id, { media_type: "movie", tmdb_id, status });
  }
  return [...rows.values()];
}

function skippedFilms(items: ImportItem[], unavailable: number[]): SkippedMovie[] {
  const missing = new Set(unavailable);
  return items.flatMap(item => {
    const selected = selectedMovie(item);
    if (selected && !missing.has(selected.tmdb_id)) return [];
    const reason = selected ? "Movie no longer available" : !item.query ? "Invalid title or year" :
      item.match?.state === "not_found" ? "No match found" : "No match selected";
    return [{ ...item.source, reason }];
  });
}

function MovieSearch({ name, onSelect }: { name: string; onSelect: (candidate: Candidate) => void }) {
  const [query, setQuery] = useState(name.slice(0, 200));
  const [results, setResults] = useState<Candidate[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setResults(null);
    try {
      const params = new URLSearchParams({ query: query.trim(), media_type: "movie" });
      const data = await api<{ items: { id: number; name: string; release_date: string | null }[] }>(
        `/api/catalog/search?${params}`, undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setResults(data.items.filter(item => Number.isSafeInteger(item.id) && item.id > 0 && item.name).map(item => ({
        tmdb_id: item.id, name: item.name, year: Number(item.release_date?.slice(0, 4)) || null,
      })));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Search failed. Try again.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="import-movie-search">
    <form onSubmit={event => void search(event)}>
      <label>Movie title<input type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <button className="secondary" disabled={busy || !query.trim()}>{busy ? "Searching…" : "Search"}</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {results?.length === 0 && <p className="muted" role="status">No movies found.</p>}
    {!!results?.length && <ul>{results.map(candidate => <li key={candidate.tmdb_id}>
      <button className="secondary" onClick={() => onSelect(candidate)}>{candidateLabel(candidate)}</button>
    </li>)}</ul>}
  </div>;
}

export default function LibraryImport({ token, onClose, onSaved, onLibrary }: {
  token: string; onClose: () => void; onSaved: () => void; onLibrary: () => void;
}) {
  const [phase, setPhase] = useState<"files" | "matching" | "review" | "saving" | "done">("files");
  const [source, setSource] = useState<"letterboxd" | "trakt">("letterboxd");
  const [files, setFiles] = useState<File[]>([]);
  const [traktFiles, setTraktFiles] = useState<{ history?: File; watchlist?: File }>({});
  const [otherRows, setOtherRows] = useState(0);
  const [tvRows, setTvRows] = useState<TraktTvRow[]>([]);
  const [items, setItems] = useState<ImportItem[]>([]);
  const [progress, setProgress] = useState<SaveProgress>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [reviewPage, setReviewPage] = useState(0);
  const [searchIndex, setSearchIndex] = useState<number | null>(null);
  const searchTrigger = useRef<HTMLButtonElement | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const [request] = useState(createImportRequester);
  const session = useRef({ token, onSaved });
  useEffect(() => { session.current = { token, onSaved }; }, [token, onSaved]);
  useEffect(() => () => activeRequest.current?.abort(), []);

  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true);
    setError("");
    try {
      await task(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "The import failed. Try again.");
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) { setBusy(false); setWaitSeconds(0); }
    }
  }

  async function lookup(initial: ImportItem[], signal: AbortSignal) {
    const next = [...initial];
    const remaining = next.flatMap(({ query, match }, index) => query && !match ? [{ query, index }] : []);
    for (let offset = 0; offset < remaining.length; offset += IMPORT_BATCH_SIZE) {
      const batch = remaining.slice(offset, offset + IMPORT_BATCH_SIZE);
      const { results } = await request<{ results: MovieMatch[] }>("match", batch.map(row => row.query),
        () => session.current.token, signal, setWaitSeconds);
      signal.throwIfAborted();
      batch.forEach(({ index }, position) => { next[index] = { ...next[index], match: results[position] }; });
      setItems([...next]);
    }
    setPhase("review");
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async signal => {
      const imported = source === "trakt"
        ? await (await import("../data/trakt")).readTrakt(traktFiles.history, traktFiles.watchlist)
        : { movies: await (await import("../data/letterboxd")).readLetterboxd(files), tv: [], otherRows: 0 };
      signal.throwIfAborted();
      setOtherRows(imported.otherRows);
      setTvRows(imported.tv);
      const initial: ImportItem[] = imported.movies.map(source => ({
        source, query: source.tmdbId ? null : matchQuery(source),
        match: source.tmdbId ? { state: "matched", candidates: [{
          tmdb_id: source.tmdbId, name: source.name, year: Number(source.year) || null,
        }] } : undefined,
      }));
      setItems(initial);
      setPhase("matching");
      await lookup(initial, signal);
    });
  }

  function save(initial: SaveProgress) {
    void run(async signal => {
      setPhase("saving");
      setProgress(initial);
      let next = initial;
      try {
        while (next.done < next.rows.length) {
          const batch = next.rows.slice(next.done, next.done + IMPORT_BATCH_SIZE);
          const receipt = await request<ImportReceipt>("commit", batch, () => session.current.token, signal, setWaitSeconds);
          signal.throwIfAborted();
          next = {
            ...next, done: next.done + batch.length, inserted: next.inserted + receipt.inserted,
            existing: next.existing + receipt.skipped - receipt.unavailable.length,
            unavailable: [...next.unavailable, ...receipt.unavailable],
          };
          setProgress(next);
        }
        while (next.tvDone < next.tvRows.length) {
          const batch = next.tvRows.slice(next.tvDone, next.tvDone + IMPORT_BATCH_SIZE);
          const receipt = await request<{ shows_added: number; episodes_added: number; unavailable: number[] }>(
            "tv", batch, () => session.current.token, signal, setWaitSeconds);
          signal.throwIfAborted();
          next = { ...next, tvDone: next.tvDone + batch.length, showsAdded: next.showsAdded + receipt.shows_added,
            episodesAdded: next.episodesAdded + receipt.episodes_added, tvUnavailable: next.tvUnavailable + receipt.unavailable.length };
          setProgress(next);
        }
        setPhase("done");
      } finally {
        // A disconnected request may have reached PostgreSQL even if its response was lost.
        if (!signal.aborted) session.current.onSaved();
      }
    });
  }

  function choose(index: number, chosen: Candidate | undefined) {
    setItems(current => current.map((item, position) => position === index ? { ...item, chosen } : item));
  }

  async function download(movies: SkippedMovie[]) {
    const { skippedMoviesCsv } = await import("../data/letterboxd");
    const url = URL.createObjectURL(new Blob(["\uFEFF", skippedMoviesCsv(movies)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `odinstream-skipped-${source}-films.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const review = items.flatMap((item, index) => item.match?.state === "matched" ? [] : [{ item, index }]);
  const unresolved = review.filter(({ item }) => !selectedMovie(item)).map(({ item }) => item);
  const rows = phase === "review" ? filmsToSave(items) : [];
  const filmCount = `${rows.length} ${rows.length === 1 ? "film" : "films"}`;
  const tvCount = `${tvRows.length} TV ${tvRows.length === 1 ? "row" : "rows"}`;
  const skipped = phase === "review" || phase === "done" ? skippedFilms(items, progress?.unavailable ?? []) : [];
  const reviewStart = reviewPage * REVIEW_PAGE_SIZE;
  const closeDisabled = phase === "saving" && busy;
  const waitMessage = waitSeconds > 0 && <p role="status">Import paused for {waitSeconds} seconds. It will resume automatically.</p>;

  return <Modal label="Import your library" className="library-import" onClose={onClose} closeDisabled={closeDisabled}>
    <h2>Import your library</h2>
    {phase === "files" && <form className="import-files" onSubmit={start}>
      <p className="muted">Import up to 3,000 rows at a time.</p>
      <label>Import source<select value={source} disabled={busy} onChange={event => {
        setSource(event.target.value === "trakt" ? "trakt" : "letterboxd");
        setFiles([]); setTraktFiles({}); setError("");
      }}><option value="letterboxd">Letterboxd</option><option value="trakt">Trakt</option></select></label>
      {source === "letterboxd" ? <>
        <p className="muted">Export your data from <a href="https://letterboxd.com/settings/data/" target="_blank" rel="noreferrer">Letterboxd settings</a>, then choose the ZIP or its watched.csv and watchlist.csv files.</p>
        <label>Letterboxd export<input type="file" accept=".zip,.csv" multiple disabled={busy}
          onChange={event => { setFiles(Array.from(event.target.files ?? [])); setError(""); }} /></label>
      </> : <>
        <p className="muted">Choose a Trakt History or Watchlist CSV for movies, saved TV shows, and episode progress.</p>
        <label>Trakt history CSV<input type="file" accept=".csv" disabled={busy}
          onChange={event => { setTraktFiles({ ...traktFiles, history: event.target.files?.[0] }); setError(""); }} /></label>
        <label>Trakt watchlist CSV<input type="file" accept=".csv" disabled={busy}
          onChange={event => { setTraktFiles({ ...traktFiles, watchlist: event.target.files?.[0] }); setError(""); }} /></label>
      </>}
      <button className="primary" disabled={busy || (source === "letterboxd" ? !files.length : !traktFiles.history && !traktFiles.watchlist)}>
        {busy ? "Reading files…" : "Find matches"}
      </button>
    </form>}
    {phase === "matching" && <>
      <p role="status">Checked {items.filter(item => item.query && item.match).length} of {items.filter(item => item.query).length} film titles against TMDB.</p>
      {waitMessage}
      {!busy && <button className="primary" onClick={() => void run(signal => lookup(items, signal))}>Retry matching</button>}
    </>}
    {phase === "review" && <>
      <ul className="import-counts" aria-label="Match results" aria-live="polite" aria-atomic="true">
        <li>{items.length - unresolved.length} matched</li>
        <li>{unresolved.filter(item => item.match?.state === "review").length} need review</li>
        <li>{unresolved.filter(item => item.match?.state === "not_found").length} not found</li>
        {unresolved.some(item => !item.query && !item.match) && <li>{unresolved.filter(item => !item.query && !item.match).length} with an invalid title or year</li>}
        {tvRows.length > 0 && <li>{tvCount} ready to verify</li>}
        {otherRows > 0 && <li>{otherRows} unsupported {otherRows === 1 ? "row" : "rows"} skipped</li>}
      </ul>
      {!!review.length && <>
        <p className="muted">Choose a match or leave the film skipped.</p>
        <ul className="import-review">
          {review.slice(reviewStart, reviewStart + REVIEW_PAGE_SIZE).map(({ item, index }) => {
            const name = item.source.name.slice(0, 200) || "Untitled film";
            const options = item.match?.candidates ?? [];
            const candidates = item.chosen && !options.some(option => option.tmdb_id === item.chosen?.tmdb_id) ? [...options, item.chosen] : options;
            return <li key={index}>
              <label><strong>{name}</strong>{item.source.year && <> ({item.source.year.slice(0, 4)})</>}
                <small>{viewingStatusLabels[item.source.status]}</small>
                <select aria-label={`Match for ${name}`} value={item.chosen?.tmdb_id ?? ""}
                  onChange={event => choose(index, candidates.find(candidate => String(candidate.tmdb_id) === event.target.value))}>
                  <option value="">Skip this film</option>
                  {candidates.map(candidate => <option key={candidate.tmdb_id} value={candidate.tmdb_id}>{candidateLabel(candidate)}</option>)}
                </select>
              </label>
              <button className="secondary" aria-expanded={searchIndex === index}
                onClick={event => {
                  searchTrigger.current = event.currentTarget;
                  setSearchIndex(searchIndex === index ? null : index);
                }}>Search for a movie</button>
              {searchIndex === index && <MovieSearch name={name} onSelect={candidate => {
                choose(index, candidate);
                setSearchIndex(null);
                searchTrigger.current?.focus();
              }} />}
            </li>;
          })}
        </ul>
        {review.length > REVIEW_PAGE_SIZE && <div className="import-pagination">
          <button className="secondary" disabled={reviewPage === 0} onClick={() => { setReviewPage(reviewPage - 1); setSearchIndex(null); }}>Previous</button>
          <span>{reviewStart + 1}–{Math.min(reviewStart + REVIEW_PAGE_SIZE, review.length)} of {review.length}</span>
          <button className="secondary" disabled={reviewStart + REVIEW_PAGE_SIZE >= review.length}
            onClick={() => { setReviewPage(reviewPage + 1); setSearchIndex(null); }}>Next</button>
        </div>}
      </>}
      <div className="confirmation-actions">
        {!rows.length && !tvRows.length && <button className="secondary" onClick={() => setPhase("done")}>Finish</button>}
        {!!(rows.length || tvRows.length) && <button className="primary" onClick={() => save({ rows, done: 0, inserted: 0, existing: 0, unavailable: [],
          tvRows, tvDone: 0, showsAdded: 0, episodesAdded: 0, tvUnavailable: 0 })}>
          Import {rows.length ? filmCount : tvCount}{rows.length > 0 && tvRows.length > 0 && ` and ${tvCount}`}
        </button>}
      </div>
    </>}
    {phase === "saving" && progress && <>
      <p role="status">Processed {progress.done + progress.tvDone} of {progress.rows.length + progress.tvRows.length} rows.</p>
      {waitMessage}
      {!busy && <button className="primary" onClick={() => save(progress)}>Resume import</button>}
    </>}
    {phase === "done" && <>
      <div role="status">
        {!!items.length && <p>Films added: {progress?.inserted ?? 0}. Already in your library: {progress?.existing ?? 0}. Films skipped: {skipped.length}.</p>}
        {!!progress?.tvRows.length && <p>TV shows added: {progress.showsAdded}. Episodes marked watched: {progress.episodesAdded}. TV rows unavailable: {progress.tvUnavailable}.</p>}
        {otherRows > 0 && <p>Unsupported rows skipped: {otherRows}.</p>}
        {!items.length && !progress?.tvRows.length && !otherRows && <p>No titles were imported.</p>}
      </div>
      <div className="confirmation-actions">
        {!!skipped.length && <button className="secondary" onClick={() => void download(skipped)}>Download skipped films</button>}
        <button className="primary" onClick={onLibrary}>View library</button>
      </div>
    </>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </Modal>;
}
