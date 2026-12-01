import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../data/api";
import { formatYear, type MediaType } from "../data/social";
import type { Actor, CreditRole } from "./ActorCredits";
import Poster from "./Poster";
import ProviderBadge from "./ProviderBadge";
import Skeleton from "./Skeleton";

type Title = {
  id: number;
  media_type: MediaType;
  name: string;
  release_date: string | null;
  overview: string;
  poster_path: string | null;
  subscription_providers?: string[];
};
type Person = Actor & { known_for_department?: string };
type SearchType = MediaType | "person" | null;
type SearchPage = { items: (Title | Person)[]; page: number; total_pages: number };
type PartialSearch = { missing: "titles" | "people"; available: SearchPage };

export default function CatalogSearch({ token, active = true, externalQuery, onClearQuery, onOpenTitle, onOpenPerson }: {
  token: string | null;
  active?: boolean;
  externalQuery?: string;
  onClearQuery?: () => void;
  onOpenTitle: (type: MediaType, id: number) => void;
  onOpenPerson: (person: Actor, role: CreditRole) => void;
}) {
  const [query, setQuery] = useState("");
  const [serviceFilter, setServiceFilter] = useState(false);
  const [mediaFilter, setMediaFilter] = useState<MediaType | "person" | null>(null);
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [resultPage, setResultPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [items, setItems] = useState<(Title | Person)[] | null>(null);
  const [error, setError] = useState("");
  const [failedPage, setFailedPage] = useState(1);
  const [partial, setPartial] = useState<PartialSearch | null>(null);
  const [loading, setLoading] = useState(false);
  const searchRequest = useRef(0);
  const searchController = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const previousToken = useRef(token);
  const external = externalQuery !== undefined;

  useEffect(() => {
    if (active) input.current?.focus();
  }, [active]);
  useEffect(() => () => searchController.current?.abort(), []);

  const loadSearch = useCallback(async (text: string, page: number, filter: boolean, type: SearchType, retry?: PartialSearch) => {
    if (!text.trim()) return;
    searchController.current?.abort();
    const controller = new AbortController();
    searchController.current = controller;
    const request = ++searchRequest.current;
    setLoading(true); setError(""); setPartial(null);
    try {
      const path = type === "person" ? "/api/catalog/people/search" : filter ? "/api/me/catalog/search" : "/api/catalog/search";
      const mediaParam = type && type !== "person" ? `&media_type=${type}` : "";
      const parameters = `query=${encodeURIComponent(text.trim())}&page=${page}`;
      const findPeople = external && type === null;
      const [primary, extra] = await Promise.allSettled([
        retry?.missing === "people" ? Promise.resolve(retry.available)
          : api<SearchPage>(`${path}?${parameters}${mediaParam}`, filter && type !== "person" ? token ?? undefined : undefined,
            { signal: controller.signal }),
        retry?.missing === "titles" ? Promise.resolve(retry.available)
          : findPeople ? api<SearchPage>(`/api/catalog/people/search?${parameters}`, undefined, { signal: controller.signal }) : Promise.resolve(null),
      ]);
      const data = primary.status === "fulfilled" ? primary.value : null;
      const people = extra.status === "fulfilled" ? extra.value : null;
      if (!data && !people && primary.status === "rejected") throw primary.reason;
      if (!controller.signal.aborted && request === searchRequest.current) {
        setMediaFilter(type);
        setItems([...(data?.items ?? []), ...(people?.items ?? [])]);
        setSubmittedQuery(text.trim()); setResultPage(page);
        setTotalPages(Math.max(data?.total_pages ?? 0, people?.total_pages ?? 0));
        setPartial(!data && people ? { missing: "titles", available: people }
          : findPeople && !people && data ? { missing: "people", available: data } : null);
      }
    } catch (err) {
      if (!controller.signal.aborted && request === searchRequest.current) {
        setSubmittedQuery(text.trim());
        setMediaFilter(type);
        setItems(null);
        setFailedPage(page);
        setError(err instanceof Error ? err.message : "Search failed.");
      }
    } finally {
      if (searchController.current === controller) searchController.current = null;
      if (!controller.signal.aborted && request === searchRequest.current) setLoading(false);
    }
  }, [external, token]);

  function search(event: FormEvent) {
    event.preventDefault();
    void loadSearch(query, 1, serviceFilter, mediaFilter);
  }

  function clearSearch() {
    searchController.current?.abort();
    searchRequest.current += 1;
    setLoading(false);
    setSubmittedQuery("");
    setItems(null);
    setQuery("");
    setError("");
    setPartial(null);
    if (external) onClearQuery?.();
    else input.current?.focus();
  }

  function toggleServiceFilter() {
    if (!token && !serviceFilter) { setError("Sign in and add streaming services in Profile to use this filter."); return; }
    const next = !serviceFilter;
    setServiceFilter(next); setError("");
    if (submittedQuery) void loadSearch(submittedQuery, 1, next, mediaFilter);
  }

  useEffect(() => {
    const changed = previousToken.current !== token;
    previousToken.current = token;
    if (!changed) return;
    searchController.current?.abort();
    searchRequest.current += 1;
    setLoading(false);
    if (serviceFilter) {
      setServiceFilter(false);
      setItems(null);
      setSubmittedQuery("");
      setError("");
    }
  }, [token, serviceFilter]);

  useEffect(() => {
    if (!active || externalQuery === undefined) return;
    setSubmittedQuery("");
    setItems(null);
    setMediaFilter(null);
    setServiceFilter(false);
    setError("");
    setPartial(null);
    if (externalQuery) void loadSearch(externalQuery, 1, false, null);
    else setLoading(false);
    return () => { searchController.current?.abort(); searchRequest.current += 1; };
  }, [active, externalQuery, loadSearch]);

  return (
    <section className="discover-page">
      <div className="discover-header">
        <div className="page-heading"><h1>Search</h1></div>
        {!external && <form className="discover-search" onSubmit={search}>
          <label htmlFor="catalog-query">Search catalog</label>
          <div>
            <input
              ref={input}
              id="catalog-query"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search movies, shows, or people"
              maxLength={200}
            />
            <button className="primary" disabled={loading || !query.trim()} type="submit">
              Search
            </button>
          </div>
        </form>}
      </div>
      {mediaFilter !== "person" && token && (!external || submittedQuery) && <div className="discover-services">
        <button type="button" className="secondary" aria-pressed={serviceFilter} disabled={loading} onClick={toggleServiceFilter}>
          Filter by my streaming services: {serviceFilter ? "On" : "Off"}
        </button>
      </div>}
      {error && <div role="alert"><p className="form-error">{error}</p>
        {submittedQuery && <button className="text-button" onClick={() => void loadSearch(submittedQuery, failedPage, serviceFilter, mediaFilter)}>Try again</button>}
      </div>}
      {partial && <div>
        <p role="status" className="muted">{partial.missing === "titles"
          ? "Title results are temporarily unavailable." : "People results are temporarily unavailable."}</p>
        <button type="button" className="text-button"
          onClick={() => void loadSearch(submittedQuery, resultPage, serviceFilter, mediaFilter, partial)}>Retry search results</button>
      </div>}
      {loading && !items && <Skeleton label="Loading search results…" variant="rows" waking />}
      {(!external || submittedQuery || error) && <div className="section-heading search-results-heading">
        {submittedQuery && <h2>Results for “{submittedQuery}”</h2>}
        <div className="search-filters" aria-label="Search categories">
          {([[null, external ? "All results" : "All titles"], ["movie", "Movies"], ["tv", "Shows"], ["person", "People"]] as const).map(([type, label]) => (
            <button key={label} className="secondary" aria-pressed={mediaFilter === type} disabled={loading}
              onClick={() => submittedQuery ? void loadSearch(submittedQuery, 1, serviceFilter, type) : setMediaFilter(type)}>{label}</button>
          ))}
          {submittedQuery && <button className="text-button" onClick={clearSearch}>Clear search</button>}
        </div>
      </div>}
      {items?.length === 0 && !loading && !error && (
        <p className="muted">{serviceFilter && mediaFilter !== "person"
          ? "No matching titles on this page. Try another results page or turn off the filter."
          : "No results found. Try another search."}</p>
      )}
      <div className="discover-results" aria-busy={loading}>
        {items?.map((item) => "media_type" in item ? (
          <button
            key={`${item.media_type}-${item.id}`}
            className="discover-result"
            onClick={() => onOpenTitle(item.media_type, item.id)}
          >
            <Poster name={item.name} posterPath={item.poster_path} size="w185" />
            <span>
              <strong>{item.name}</strong>
              <small>
                {item.media_type === "tv" ? "TV show" : "Movie"}
                {formatYear(item.release_date) ? ` · ${formatYear(item.release_date)}` : ""}
              </small>
              <ProviderBadge mediaType={item.media_type} id={item.id} providers={item.subscription_providers} inline />
            </span>
          </button>
        ) : (
          <button key={`person-${item.id}`} className="discover-result" onClick={() => onOpenPerson(item, item.known_for_department === "Directing" ? "director" : "acting")}>
            <Poster name={item.name} posterPath={item.profile_path ?? null} size="w185" />
            <span><strong>{item.name}</strong><small>{item.known_for_department || "Person"}</small></span>
          </button>
        ))}
      </div>
      {items && totalPages > 1 && <div className="pagination" aria-label="Search result pages">
        <button className="secondary" disabled={loading || resultPage <= 1} onClick={() => void loadSearch(submittedQuery, resultPage - 1, serviceFilter, mediaFilter)}>Previous page</button>
        <span> Page {resultPage} of {totalPages} </span>
        <button className="secondary" disabled={loading || resultPage >= Math.min(totalPages, 500)} onClick={() => void loadSearch(submittedQuery, resultPage + 1, serviceFilter, mediaFilter)}>Next page</button>
        {serviceFilter && mediaFilter !== "person" && <p className="muted small">Page numbers refer to all search results before filtering.</p>}
      </div>}
    </section>
  );
}
