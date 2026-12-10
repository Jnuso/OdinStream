import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../data/api";
import { cachedCatalog } from "../data/catalogCache";
import { createImportRequester, IMPORT_BATCH_SIZE, matchQuery } from "../data/libraryImport";
import type { Candidate, ImportReceipt, MatchMovie, MovieMatch, SaveMovie } from "../data/libraryImport";
import type { MovieStatus, SkippedMovie, SourceMovie } from "../data/letterboxd";
import type { TraktTvPreview, TraktTvRow } from "../data/trakt";
import { viewingStatusLabels } from "../data/libraryCache";
import Modal from "./Modal";
import Poster from "./Poster";
import "./LibraryImport.css";

type ImportItem = { source: SourceMovie; query: MatchMovie | null; match?: MovieMatch; chosen?: Candidate };
type ReviewFilter = "all" | "review" | "not_found";
type SaveProgress = { rows: SaveMovie[]; done: number; inserted: number; existing: number; unavailable: number[];
  tvRows: TraktTvRow[]; tvDone: number; showsAdded: number; episodesAdded: number; tvUnavailable: number };
const REVIEW_PAGE_SIZE = 20;
type CatalogPreview = Pick<Candidate, "name" | "poster_path" | "overview" | "release_date">;

function candidateLabel(candidate: Candidate) {
  return `${candidate.name} (${candidate.year ?? "year unknown"})`;
}

function selectedMovie(item: ImportItem) {
  return item.chosen ?? (item.match?.state === "matched" ? item.match.candidates[0] : undefined);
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

function TitleCard({ name, poster_path, overview, release_date }: CatalogPreview) {
  const release = release_date && /^\d{4}-\d{2}-\d{2}$/.test(release_date) ? new Date(`${release_date}T00:00:00Z`) : null;
  return <span className="import-title-card">
    <Poster name={name} posterPath={poster_path ?? null} size="w185" />
    <span>
      <strong>{name}</strong>
      {release && Number.isFinite(release.getTime()) &&
        <small>{new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(release)}</small>}
      {overview && <span className="import-synopsis">{overview}</span>}
    </span>
  </span>;
}

function CatalogTitleCard({ fallback, id, mediaType }: { fallback: CatalogPreview; id: number; mediaType: "movie" | "tv" }) {
  const path = `/api/catalog/${mediaType}/${id}`;
  const [loaded, setLoaded] = useState<{ path: string; details: CatalogPreview }>();
  useEffect(() => {
    let active = true;
    void cachedCatalog<CatalogPreview>(path).then(details => {
      if (active && details?.name) setLoaded({ path, details });
    }).catch(() => {});
    return () => { active = false; };
  }, [path]);
  return <TitleCard {...(loaded?.path === path ? loaded.details : fallback)} />;
}

function TitleSearch({ name, mediaType, onSelect }: {
  name: string; mediaType: "movie" | "tv"; onSelect: (candidate: Candidate) => void;
}) {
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
      const params = new URLSearchParams({ query: query.trim(), media_type: mediaType });
      const data = await api<{ items: (CatalogPreview & { id: number })[] }>(
        `/api/catalog/search?${params}`, undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setResults(data.items.filter(item => Number.isSafeInteger(item.id) && item.id > 0 && item.name).map(item => ({
        ...item, tmdb_id: item.id, year: Number(item.release_date?.slice(0, 4)) || null,
      })));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Search failed. Try again.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const titleType = mediaType === "movie" ? "Movie" : "TV show";
  return <div className="import-title-editor">
    <form onSubmit={event => void search(event)}>
      <label>{titleType} title<input type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <button className="secondary" disabled={busy || !query.trim()}>{busy ? "Searching…" : "Search"}</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {results?.length === 0 && <p className="muted" role="status">{mediaType === "movie" ? "No movies found." : "No TV shows found."}</p>}
    {!!results?.length && <ul>{results.map(candidate => <li key={candidate.tmdb_id}>
      <button className="secondary import-search-choice" aria-label={candidateLabel(candidate)} onClick={() => onSelect(candidate)}>
        <TitleCard {...candidate} name={candidateLabel(candidate)} />
      </button>
    </li>)}</ul>}
  </div>;
}

function EpisodeEditor({ row, onChange }: { row: TraktTvRow; onChange: (row: TraktTvRow) => void }) {
  const max = 2147483647;
  function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const season = Number(fields.get("season"));
    const episode = Number(fields.get("episode"));
    if (row.season_number !== season || row.episode_number !== episode) {
      onChange({ ...row, season_number: season, episode_number: episode, episode_tmdb_id: undefined });
    }
  }
  return <div className="import-title-editor">
    <form onSubmit={update}>
      <label>Season<input name="season" type="number" min={0} max={max} required defaultValue={row.season_number} /></label>
      <label>Episode<input name="episode" type="number" min={1} max={max} required defaultValue={row.episode_number} /></label>
      <button className="secondary">Update episode</button>
    </form>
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
  const [tvEntries, setTvEntries] = useState<TraktTvPreview[]>([]);
  const [items, setItems] = useState<ImportItem[]>([]);
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set());
  const [progress, setProgress] = useState<SaveProgress>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("all");
  const [reviewPage, setReviewPage] = useState(0);
  const [searchIndex, setSearchIndex] = useState<number | null>(null);
  const activeFilter = useRef<HTMLButtonElement | null>(null);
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
    const remaining = initial.flatMap(({ query, match }, index) => query && !match ? [{ query, index }] : []);
    for (let offset = 0; offset < remaining.length; offset += IMPORT_BATCH_SIZE) {
      const batch = remaining.slice(offset, offset + IMPORT_BATCH_SIZE);
      const { results } = await request<{ results: MovieMatch[] }>("match", batch.map(row => row.query),
        () => session.current.token, signal, setWaitSeconds);
      signal.throwIfAborted();
      if (results.length !== batch.length) throw new Error("Some match results could not be read. Try matching again.");
      const matches = new Map(batch.map(({ index }, position) => [index, results[position]]));
      setItems(current => current.map((item, index) => {
        const match = matches.get(index);
        return match ? { ...item, match } : item;
      }));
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
      setTvEntries(imported.tv);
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
    if (chosen && reviewFilter !== "all") activeFilter.current?.focus();
    setItems(current => current.map((item, position) => position === index ? { ...item, chosen } : item));
  }

  function setIncluded(index: number, include: boolean) {
    setExcluded(current => {
      const next = new Set(current);
      if (include) next.delete(index);
      else next.add(index);
      return next;
    });
    if (!include) {
      if (reviewFilter !== "all") activeFilter.current?.focus();
      if (searchIndex === index) setSearchIndex(null);
    }
  }

  function updateTv(index: number, entry: TraktTvPreview) {
    setTvEntries(current => current.map((item, position) => position === index ? entry : item));
  }

  function editTitle(index: number, trigger: HTMLButtonElement) {
    searchTrigger.current = trigger;
    setSearchIndex(searchIndex === index ? null : index);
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

  const includedFilms = items.filter((_, index) => !excluded.has(index));
  const rows = phase === "review" ? filmsToSave(includedFilms) : [];
  const tvRows = tvEntries.flatMap(({ row }, index) => excluded.has(items.length + index) ? [] : [row]);
  const filmCount = `${rows.length} ${rows.length === 1 ? "film" : "films"}`;
  const tvCount = `${tvRows.length} TV ${tvRows.length === 1 ? "row" : "rows"}`;
  const skipped = phase === "done" ? skippedFilms(includedFilms, progress?.unavailable ?? []) : [];
  const review = [...items, ...tvEntries].map((item, index) => ({ item, index }));
  const unresolved = review.filter(({ item, index }) =>
    "source" in item && !excluded.has(index) && !selectedMovie(item));
  const matchedCount = review.filter(({ item, index }) =>
    "source" in item && !excluded.has(index) && !!selectedMovie(item)).length;
  const needsReview = unresolved.filter(({ item }) => "source" in item && item.match?.state === "review");
  const notFound = unresolved.filter(({ item }) => "source" in item && item.match?.state === "not_found");
  const invalidCount = unresolved.filter(({ item }) => "source" in item && !item.query && !item.match).length;
  const lookupCount = items.filter(item => item.query).length;
  const pendingCount = items.filter(item => item.query && !item.match).length;
  const filteredReview = { all: review, review: needsReview, not_found: notFound }[reviewFilter];
  const currentPage = Math.min(reviewPage, Math.max(0, Math.ceil(filteredReview.length / REVIEW_PAGE_SIZE) - 1));
  const reviewStart = currentPage * REVIEW_PAGE_SIZE;
  const filters: { value: ReviewFilter; label: string }[] = [
    { value: "all", label: `All (${review.length})` },
    { value: "review", label: `${needsReview.length} need review` },
    { value: "not_found", label: `${notFound.length} not found` },
  ];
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
    {(phase === "matching" || phase === "review") && <>
      <h3>Import preview</h3>
      <p className="muted">All shows every title. Filter the list to review a match or search for a missing title.</p>
      <ul className="import-counts" aria-label="Match results" aria-live="polite" aria-atomic="true">
        {filters.map(({ value, label }) => <li key={value} className="import-filter">
          <button type="button" className="secondary" aria-pressed={reviewFilter === value}
            ref={reviewFilter === value ? activeFilter : undefined}
            onClick={() => { setReviewFilter(value); setReviewPage(0); setSearchIndex(null); }}>{label}</button>
        </li>)}
        <li>{matchedCount} matched</li>
        {invalidCount > 0 && <li>{invalidCount} with an invalid title or year</li>}
        {tvRows.length > 0 && <li>{tvCount} ready to verify</li>}
        {excluded.size > 0 && <li>{excluded.size} excluded</li>}
        {otherRows > 0 && <li>{otherRows} unsupported {otherRows === 1 ? "row" : "rows"} skipped</li>}
      </ul>
      {phase === "matching" && <>
        <p role="status">Checked {lookupCount - pendingCount} of {lookupCount} film titles against TMDB.</p>
        {waitMessage}
        {!busy && <button className="secondary" onClick={() => void run(signal => lookup(items, signal))}>Retry matching</button>}
      </>}
      {!filteredReview.length && <p className="muted">
        {reviewFilter === "review" ? "No titles need review." : "No titles without a match."}
      </p>}
      {!!filteredReview.length && <>
        <ul className="import-review" aria-label="Import preview">
          {filteredReview.slice(reviewStart, reviewStart + REVIEW_PAGE_SIZE).map(({ item, index }) => {
            const include = !excluded.has(index);
            if ("row" in item) {
              const { row } = item;
              const name = item.title.slice(0, 200) || `TV show ${row.tmdb_id}`;
              const episode = row.episode_number !== undefined;
              const description = episode ? `Season ${row.season_number}, episode ${row.episode_number} · Watched` : "TV show · Watchlist";
              return <li key={index} className={include ? undefined : "import-excluded"}>
                {include ? <CatalogTitleCard fallback={{ name }} id={row.tmdb_id} mediaType="tv" /> : <strong>{name}</strong>}
                <small>{description}</small>
                <div className="import-row-actions">
                  <label><input type="checkbox" checked={include} aria-label={`Include ${name}, ${description}`}
                    onChange={event => setIncluded(index, event.target.checked)} /> Include</label>
                  <button className="secondary" disabled={!include} aria-expanded={searchIndex === index}
                    onClick={event => editTitle(index, event.currentTarget)}>{episode ? "Edit episode" : "Change TV show"}</button>
                </div>
                {searchIndex === index && <>
                  <TitleSearch key={row.tmdb_id} name={item.title} mediaType="tv" onSelect={candidate => {
                    updateTv(index - items.length, { title: candidate.name, row: candidate.tmdb_id === row.tmdb_id
                      ? row : { ...row, tmdb_id: candidate.tmdb_id, episode_tmdb_id: undefined } });
                    setSearchIndex(null);
                    searchTrigger.current?.focus();
                  }} />
                  {episode && <EpisodeEditor row={row} onChange={next => updateTv(index - items.length, { ...item, row: next })} />}
                </>}
              </li>;
            }
            const name = item.source.name.slice(0, 200) || "Untitled film";
            const selected = selectedMovie(item);
            const pending = !!item.query && !item.match;
            const options = item.match?.candidates ?? [];
            const candidates = item.chosen && !options.some(option => option.tmdb_id === item.chosen?.tmdb_id) ? [...options, item.chosen] : options;
            return <li key={index} className={include ? undefined : "import-excluded"}>
              {include && item.match?.state === "matched" && selected
                ? item.source.tmdbId && !item.chosen
                  ? <CatalogTitleCard fallback={{ ...selected, name: candidateLabel(selected) }} id={selected.tmdb_id} mediaType="movie" />
                  : <TitleCard {...selected} name={candidateLabel(selected)} />
                : <><strong>{name}</strong>{item.source.year && <> ({item.source.year.slice(0, 4)})</>}</>}
              {include && item.match?.state !== "matched" && (candidates.length > 0
                ? <fieldset className="import-match-options">
                  <legend>Match for {name}</legend>
                  {candidates.map(candidate => <label className="import-match-option" key={candidate.tmdb_id}>
                    <input type="radio" name={`import-match-${index}`}
                      aria-label={`${candidateLabel(candidate)} · TMDB ${candidate.tmdb_id}`}
                      checked={item.chosen?.tmdb_id === candidate.tmdb_id} onChange={() => choose(index, candidate)} />
                    <span>
                      <TitleCard {...candidate} name={candidateLabel(candidate)} />
                      <small className="import-candidate-id">TMDB {candidate.tmdb_id}</small>
                    </span>
                  </label>)}
                  <label className="import-skip-choice"><input type="radio" name={`import-match-${index}`}
                    checked={!item.chosen} onChange={() => choose(index, undefined)} /> Skip this film</label>
                </fieldset>
                : <small>{pending ? (busy ? "Looking for matches…" : "Still needs matching")
                  : item.query ? "No match found" : "Invalid title or year"}</small>)}
              <div className="import-row-actions">
                <label><input type="checkbox" checked={include} aria-label={`Include ${name}`}
                  onChange={event => setIncluded(index, event.target.checked)} /> Include</label>
                <label>Status<select aria-label={`Status for ${name}`} disabled={!include} value={item.source.status}
                  onChange={event => {
                    const status = event.target.value as MovieStatus;
                    setItems(current => current.map((film, position) => position === index
                      ? { ...film, source: { ...film.source, status } } : film));
                  }}>
                  <option value="watched">{viewingStatusLabels.watched}</option>
                  <option value="watchlist">{viewingStatusLabels.watchlist}</option>
                </select></label>
                <button className="secondary" disabled={!include || pending} aria-expanded={searchIndex === index}
                  onClick={event => editTitle(index, event.currentTarget)}>{selected ? "Change match" : "Search for a movie"}</button>
              </div>
              {searchIndex === index && <TitleSearch name={name} mediaType="movie" onSelect={candidate => {
                choose(index, candidate);
                setSearchIndex(null);
                if (reviewFilter === "all") searchTrigger.current?.focus();
              }} />}
            </li>;
          })}
        </ul>
        {filteredReview.length > REVIEW_PAGE_SIZE && <div className="import-pagination">
          <button className="secondary" disabled={currentPage === 0} onClick={() => { setReviewPage(currentPage - 1); setSearchIndex(null); }}>Previous</button>
          <span>{reviewStart + 1}–{Math.min(reviewStart + REVIEW_PAGE_SIZE, filteredReview.length)} of {filteredReview.length}</span>
          <button className="secondary" disabled={reviewStart + REVIEW_PAGE_SIZE >= filteredReview.length}
            onClick={() => { setReviewPage(currentPage + 1); setSearchIndex(null); }}>Next</button>
        </div>}
      </>}
      {phase === "review" && <div className="confirmation-actions">
        {!rows.length && !tvRows.length && <button className="secondary" onClick={() => setPhase("done")}>Finish</button>}
        {!!(rows.length || tvRows.length) && <button className="primary" onClick={() => save({ rows, done: 0, inserted: 0, existing: 0, unavailable: [],
          tvRows, tvDone: 0, showsAdded: 0, episodesAdded: 0, tvUnavailable: 0 })}>
          Import {rows.length ? filmCount : tvCount}{rows.length > 0 && tvRows.length > 0 && ` and ${tvCount}`}
        </button>}
      </div>}
    </>}
    {phase === "saving" && progress && <>
      <p role="status">Processed {progress.done + progress.tvDone} of {progress.rows.length + progress.tvRows.length} rows.</p>
      {waitMessage}
      {!busy && <button className="primary" onClick={() => save(progress)}>Resume import</button>}
    </>}
    {phase === "done" && <>
      <div role="status">
        {!!includedFilms.length && <p>Films added: {progress?.inserted ?? 0}. Already in your library: {progress?.existing ?? 0}. Films skipped: {skipped.length}.</p>}
        {!!progress?.tvRows.length && <p>TV shows added: {progress.showsAdded}. Episodes marked watched: {progress.episodesAdded}. TV rows unavailable: {progress.tvUnavailable}.</p>}
        {otherRows > 0 && <p>Unsupported rows skipped: {otherRows}.</p>}
        {!includedFilms.length && !progress?.tvRows.length && !otherRows && <p>No titles were imported.</p>}
      </div>
      <div className="confirmation-actions">
        {!!skipped.length && <button className="secondary" onClick={() => void download(skipped)}>Download skipped films</button>}
        <button className="primary" onClick={onLibrary}>View library</button>
      </div>
    </>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </Modal>;
}
