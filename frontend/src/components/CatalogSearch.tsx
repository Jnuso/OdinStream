import TitleTile from "./TitleTile";
import type { SearchFilter } from "../data/routes";
import { avatarColor, initials, searchProfiles, type Profile } from "../data/social";
import { ServicesFilterToggle } from "./ServicesFilter";
import { useServicesFilter } from "./ServicesFilterContext";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../data/api";
import { prefetchTitle } from "../data/catalogCache";
import { type MediaType } from "../data/social";
import type { CastCrewMember } from "./ActorPortrait";
import RouteLink from "./RouteLink";
import Poster from "./Poster";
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
type Person = CastCrewMember & { known_for_department?: string };
type SearchType = SearchFilter | null;
type UserResults = { key: string; items: Profile[] | null };
const USER_PREVIEW_LIMIT = 4;
type SearchPage = { items: (Title | Person)[]; page: number; total_pages: number };
type PartialSearch = { missing: "titles" | "people"; available: SearchPage };

export default function CatalogSearch({ token, active = true, externalQuery, externalPage = 1, externalFilter = null, onViewChange, onClearQuery }: {
  token: string | null;
  active?: boolean;
  externalQuery?: string;
  externalPage?: number;
  externalFilter?: SearchFilter | null;
  onViewChange?: (page: number, filter: SearchFilter | null) => void;
  onClearQuery?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [localFilter, setLocalFilter] = useState(false);
  const services = useServicesFilter();
  const serviceFilter = Boolean(token) && (services?.enabled ?? localFilter);
  const ready = !token || services?.ready !== false;
  const [mediaFilter, setMediaFilter] = useState<SearchType>(null);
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
  const [userResults, setUserResults] = useState<UserResults | null>(null);
  const [userAttempt, setUserAttempt] = useState(0);
  const userQuery = external && active && token ? externalQuery?.trim() ?? "" : "";
  const findUsers = Boolean(userQuery) && (externalFilter === "user" || (!externalFilter && externalPage <= 1));
  const userKey = findUsers ? `${userQuery}\n${userAttempt}` : null;

  useEffect(() => {
    if (active) input.current?.focus();
  }, [active]);
  useEffect(() => () => searchController.current?.abort(), []);

  useEffect(() => {
    if (!userKey || !token) return;
    const controller = new AbortController();
    searchProfiles(token, userQuery, externalFilter === "user" ? 20 : USER_PREVIEW_LIMIT + 1, controller.signal).then(
      items => setUserResults({ key: userKey, items }),
      () => { if (!controller.signal.aborted) setUserResults({ key: userKey, items: null }); });
    return () => controller.abort();
  }, [externalFilter, token, userKey, userQuery]);
  const users = userKey && userResults?.key === userKey ? userResults : null;
  const usersLoading = Boolean(userKey) && !users;
  const usersFailed = Boolean(users) && users?.items === null;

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
    if (!token && !serviceFilter) { setError("Sign in and add streaming services in Settings > Taste to use this filter."); return; }
    const next = !serviceFilter;
    (services?.setEnabled ?? setLocalFilter)(next); setError("");
    if (submittedQuery && !external) void loadSearch(submittedQuery, 1, next, mediaFilter);
  }

  useEffect(() => {
    const changed = previousToken.current !== token;
    previousToken.current = token;
    if (!changed) return;
    searchController.current?.abort();
    searchRequest.current += 1;
    setLoading(false);
    if (serviceFilter) {
      setLocalFilter(false);
      setItems(null);
      setSubmittedQuery("");
      setError("");
    }
  }, [token, serviceFilter]);

  useEffect(() => {
    if (!active || externalQuery === undefined || !ready) return;
    setSubmittedQuery("");
    setItems(null);
    setMediaFilter(externalFilter);
    setError("");
    setPartial(null);
    if (externalQuery && externalFilter === "user") { setSubmittedQuery(externalQuery.trim()); setLoading(false); }
    else if (externalQuery) void loadSearch(externalQuery, externalPage, serviceFilter, externalFilter);
    else setLoading(false);
    return () => { searchController.current?.abort(); searchRequest.current += 1; };
  }, [active, externalQuery, externalPage, externalFilter, loadSearch, ready, serviceFilter]);

  function changeView(page: number, filter: SearchType) {
    if (onViewChange && submittedQuery) onViewChange(page, filter);
    else if (submittedQuery) void loadSearch(submittedQuery, page, serviceFilter, filter);
    else setMediaFilter(filter);
  }

  const complete = items !== null && !loading && !error && !partial;
  useEffect(() => {
    if (!active || !external || !complete || externalQuery !== submittedQuery || externalPage !== resultPage ||
      externalFilter !== mediaFilter) return;
    const queryName = submittedQuery.trim().toLowerCase();
    const match = items.find((item): item is Title => "media_type" in item && item.name.toLowerCase() === queryName);
    if (match) return prefetchTitle(match.media_type, match.id);
  }, [active, complete, external, externalFilter, externalPage, externalQuery, items, mediaFilter, resultPage, submittedQuery]);
  const empty = complete && items.length === 0;
  let resultsStatus = "";
  if (empty) {
    resultsStatus = serviceFilter && mediaFilter !== "person"
      ? "No matching titles on this page. Try another results page or turn off the filter."
      : "No results found. Try another search.";
  } else if (complete) {
    const count = items.length;
    const page = totalPages > 1 ? ` Page ${resultPage} of ${totalPages}.` : "";
    resultsStatus = `${count} ${count === 1 ? "result" : "results"} for “${submittedQuery}”.${page}`;
  }

  return (
    <section className="catalog-page">
      <div className="catalog-header">
        <div className="page-heading"><h1>Search</h1></div>
        {!external && <form className="catalog-search" onSubmit={search}>
          <label htmlFor="catalog-query">Search catalog</label>
          <div>
            <input
              ref={input}
              id="catalog-query"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search titles, cast & crew"
              maxLength={200}
            />
            <button className="primary" disabled={loading || !query.trim()} type="submit">
              Search
            </button>
          </div>
        </form>}
      </div>
      {mediaFilter !== "person" && mediaFilter !== "user" && token && (!external || submittedQuery) && <div className="catalog-services">
        <ServicesFilterToggle enabled={serviceFilter} disabled={loading} onChange={toggleServiceFilter} />
      </div>}
      {error && <div role="alert"><p className="form-error">{error}</p>
        {token && serviceFilter && <RouteLink to={{ name: "profile", id: "me", section: "settings", settingsSection: "taste" }}>Edit taste</RouteLink>}
        {submittedQuery && <button className="text-button" onClick={() => void loadSearch(submittedQuery, failedPage, serviceFilter, mediaFilter)}>Try again</button>}
      </div>}
      {partial && <div>
        <p role="status" className="muted">{partial.missing === "titles"
          ? "Title results are temporarily unavailable." : "Cast & crew results are temporarily unavailable."}</p>
        <button type="button" className="text-button"
          onClick={() => void loadSearch(submittedQuery, resultPage, serviceFilter, mediaFilter, partial)}>Retry search results</button>
      </div>}
      {loading && !items && <Skeleton label="Loading search results…" variant="rows" waking />}
      {(!external || submittedQuery || error) && <div className="section-heading search-results-heading">
        {submittedQuery && <h2>Results for “{submittedQuery}”</h2>}
        <div className="search-filters" aria-label="Search categories">
          {([[null, "All"], ["movie", "Movies"], ["tv", "Shows"], ["person", "Cast & crew"], ["user", "Users"]] as const).map(([type, label]) => (
            <button key={label} className="secondary" aria-pressed={mediaFilter === type} disabled={loading}
              onClick={() => changeView(1, type)}>{label}</button>
          ))}
          {submittedQuery && <button className="text-button" onClick={clearSearch}>Clear search</button>}
        </div>
      </div>}
      {mediaFilter === "user" && submittedQuery && !token && <p className="muted">
        <RouteLink to={{ name: "account" }}>Sign in</RouteLink> to search for users.
      </p>}
      {usersFailed && <div role="alert"><p className="form-error">Users couldn’t be loaded.</p>
        <button className="text-button" onClick={() => setUserAttempt(value => value + 1)}>Try again</button></div>}
      {mediaFilter === "user" && usersLoading && <p className="muted" role="status">Searching users…</p>}
      {mediaFilter === "user" && users?.items?.length === 0 && <p className="muted" role="status">No users match “{submittedQuery}”.</p>}
      {!!users?.items?.length && (mediaFilter === "user" || mediaFilter === null) && <section className="user-results" aria-label="Users">
        {mediaFilter === null && <h3>Users</h3>}
        <ul>
          {users.items.slice(0, mediaFilter === "user" ? undefined : USER_PREVIEW_LIMIT).map(profile => <li key={profile.id}>
            <RouteLink className="author-link" to={{ name: "profile", id: profile.id, section: "overview" }}>
              <span className={`avatar ${avatarColor(profile.id)}`} aria-hidden="true">{initials(profile.display_name)}</span>
              <span><strong>{profile.display_name}</strong><small>@{profile.handle}{profile.viewer_follows ? " · Following"
                : profile.follows_viewer ? " · Follows you" : profile.visibility === "private" ? " · Private" : ""}</small></span>
            </RouteLink>
          </li>)}
        </ul>
        {mediaFilter === null && users.items.length > USER_PREVIEW_LIMIT &&
          <button className="text-button" disabled={loading} onClick={() => changeView(1, "user")}>See all users</button>}
      </section>}
      {mediaFilter === "user" && users?.items && users.items.length > 0 && <p role="status" className="sr-only">
        {users.items.length} {users.items.length === 1 ? "user" : "users"} for “{submittedQuery}”.</p>}
      <p role="status" className={empty ? "muted" : "sr-only"}>{resultsStatus}</p>
      <div className="catalog-results" aria-busy={loading}>
        {items?.map((item) => "media_type" in item ? (
          <TitleTile key={`${item.media_type}-${item.id}`} title={item} providers={item.subscription_providers} inlineProvider />
        ) : (
          <RouteLink key={`person-${item.id}`} className="catalog-result" to={{ name: "cast-crew", id: item.id, role: item.known_for_department === "Directing" ? "director" : "acting" }}>
            <Poster name={item.name} posterPath={item.profile_path ?? null} size="w185" />
            <span><strong>{item.name}</strong><small>{item.known_for_department || "Person"}</small></span>
          </RouteLink>
        ))}
      </div>
      {items && totalPages > 1 && <div className="pagination" aria-label="Search result pages">
        <button className="secondary" disabled={loading || resultPage <= 1} onClick={() => changeView(resultPage - 1, mediaFilter)}>Previous page</button>
        <span> Page {resultPage} of {totalPages} </span>
        <button className="secondary" disabled={loading || resultPage >= Math.min(totalPages, 500)} onClick={() => changeView(resultPage + 1, mediaFilter)}>Next page</button>
        {serviceFilter && mediaFilter !== "person" && <p className="muted small">Page numbers refer to all search results before filtering.</p>}
      </div>}
    </section>
  );
}
