import { useEffect, useRef, useState } from "react";
import { useAppContext } from "../AppContext";
import { isDemo } from "../data/demoMode";
import { ApiError } from "../data/api";
import { goBack, navigateRoute } from "../data/navigation";
import type { SearchRoute } from "../data/routes";
import { genres, roleFor, useMatchesFor } from "../data/search";
import { SearchCategories } from "../components/SearchEntry";
import { useServicesFilter } from "../components/ServicesFilterContext";
import { PosterShelf } from "../components/Browse";
import Modal from "../components/Modal";
import RouteLink from "../components/RouteLink";
import Skeleton from "../components/Skeleton";
import { ActorPortrait } from "../components/ActorPortrait";

const thisYear = new Date().getFullYear();
function Filters({ route, close }: { route: SearchRoute; close: () => void }) {
  const { signedIn } = useAppContext();
  const preferences = useServicesFilter();
  const [genre, setGenre] = useState(route.genre || "");
  const [year, setYear] = useState(route.year || "");
  const [services, setServices] = useState(!!route.services);
  const first = useRef<HTMLSelectElement>(null);
  const years = Array.from({ length: thisYear - 1879 }, (_, i) => String(thisYear + 1 - i));
  return <Modal label="Filter titles" className="filter-dialog" onClose={close} initialFocus={first}>
    <form onSubmit={event => {
      event.preventDefault();
      if (signedIn) preferences?.setEnabled(services);
      navigateRoute({ ...route, page: undefined, genre: genre || undefined, year: year || undefined,
        services: signedIn ? services : undefined });
      close();
    }}>
      <h2>Filter titles</h2>
      <label>Genre
        <select ref={first} value={genre} onChange={event => setGenre(event.target.value)} className="field-control">
          <option value="">Any genre</option>
          {Object.keys(genres).map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <label>Release year
        <select value={year} className="field-control" onChange={event => setYear(event.target.value)}>
          <option value="">All years</option>
          <option value="2024-2025">2024–25</option><option value="2020-2023">2020–23</option>
          {years.map(year => <option key={year}>{year}</option>)}
        </select>
      </label>
      <div>
        <h3>Streaming</h3>
        {signedIn ? <label className="services-check"><input type="checkbox" checked={services}
          onChange={event => setServices(event.target.checked)} />On my services</label>
          : <RouteLink to={{ name: "account" }} className="link-action">Sign in to filter by your services</RouteLink>}
      </div>
      <div className="editor-actions">
        <button type="button" className="link-action" onClick={() => { setGenre(""); setYear(""); setServices(false); }}>Reset filters</button>
        <button className="primary">Apply filters</button>
      </div>
    </form>
  </Modal>;
}

export default function SearchPage({ route }: { route: SearchRoute }) {
  const { signedIn, token } = useAppContext();
  const [filtering, setFiltering] = useState(false);
  const { query, filter, page = 1 } = route;
  const onlyPeople = filter === "actor" || filter === "director" || filter === "person";
  const preferences = useServicesFilter();
  const ready = onlyPeople || !token || route.services !== undefined || preferences?.ready !== false;
  const services = signedIn && (route.services ?? preferences?.enabled);
  const matches = useMatchesFor({ ...route, query: ready ? query : "", services });
  const selected = [route.genre, route.year?.replace("-", "–"), services && "On my services"].filter(Boolean);
  const open = () => document.getElementById("open-search")?.click();
  useEffect(() => {
    if (query) document.title = `${query} · Search · OdinStream`;
    return () => { document.title = "OdinStream"; };
  }, [query]);
  const mediaTitle = filter === "movie" ? "Movies" : filter === "tv" ? "TV shows" : "Movies and TV shows";
  const peopleTitle = filter === "actor" ? "Actors" : filter === "director" ? "Directors" : "Cast & crew";
  const total = matches.people.length + matches.titles.length;
  return <section className="personal-page results-page">
    <div className="browse-toolbar">
      <button className="link-action" onClick={open}>‹&nbsp; Quick search</button>
      <button className="exit-search" aria-label="Close results" onClick={goBack}>×</button>
    </div>
    <div className="personal-heading">
      <h1>{query ? `Results for “${query}”` : "Search"}</h1>
      {!onlyPeople && query && <button className="secondary" aria-haspopup="dialog" onClick={() => setFiltering(true)}>
        Filters{selected.length ? ` (${selected.length})` : ""} <span aria-hidden="true">⌄</span>
      </button>}
    </div>
    {query ? <>
      <SearchCategories filter={filter} change={type => navigateRoute({ ...route, filter: type, page: undefined })} />
      {!onlyPeople && selected.length > 0 && <div className="controls-line selected-filters">
        <span>{selected.join(" · ")}</span>
        <button type="button" className="link-action" onClick={() => {
          if (signedIn) preferences?.setEnabled(false);
          navigateRoute({ name: "search", query, filter, services: signedIn ? false : undefined });
        }}>Clear filters</button>
      </div>}
      <p className="sr-only" role="status">{!ready || matches.loading ? "Searching…" :
        `${total} ${total === 1 ? "result" : "results"} for “${query}”.`}</p>
      {matches.failure && <div className="quiet-state" role="alert">
        {matches.failure instanceof ApiError && matches.failure.code === "no_streaming_services"
          ? <RouteLink className="link-action" to={{ name: "profile", id: "me", section: "settings", settingsSection: "taste" }}>Choose your services</RouteLink>
          : <>Couldn’t load {matches.missing}. <button className="link-action" onClick={matches.retry}>Retry search results</button></>}
      </div>}
      {(!ready || matches.loading) && !total && <Skeleton variant="posters" label="Searching…" count={6} waking />}
      {!!matches.people.length && <section>
        <div className="shelf-heading"><h2>{peopleTitle}</h2>
          {!onlyPeople && matches.people.length > 2 &&
            <RouteLink className="link-action" to={{ name: "search", query, filter: "person" }}>View all</RouteLink>}
        </div>
        <div className="people-grid">
          {matches.people.slice(0, onlyPeople ? undefined : 2).map(person => {
            const role = roleFor(person, filter);
            return <RouteLink key={person.id} to={{ name: "cast-crew", id: person.id, role }} className="person-result">
              <ActorPortrait actor={person} size="w185" />
              <div><strong>{person.name}</strong>
                <small>{[role === "director" ? "Director" : "Actor", person.known_for?.[0]].filter(Boolean).join("  ·  ")}</small>
              </div>
              <span className="link-action">View credits&nbsp; ›</span>
            </RouteLink>;
          })}
        </div>
      </section>}
      {!!matches.titles.length && <section>
        <div className="shelf-heading"><h2>{mediaTitle}</h2></div>
        <PosterShelf label={mediaTitle} grid items={matches.titles} variant="label" eager />
      </section>}
      {ready && !matches.loading && !matches.failure && !matches.titles.length && (!total || !!selected.length && !onlyPeople) &&
        <p className="quiet-state">{matches.pages > 1 ? "No matching results on this page." : "No matches. Try a different name or filter."}</p>}
      {(matches.pages > 1 || page > 1) && <div className="result-pages">
        {page > 1 && <RouteLink className="secondary" to={{ ...route, page: page - 1 }}>Previous page</RouteLink>}
        <span>Page {page}{matches.pages >= page && ` of ${matches.pages}`}</span>
        {page < matches.pages && <RouteLink className="secondary" to={{ ...route, page: page + 1 }}>Next page</RouteLink>}
      </div>}
      {signedIn && !isDemo && !filter && <RouteLink className="link-action find-members"
        to={{ name: "search", query, filter: "user" }}>Search OdinStream users for “{query}” ›</RouteLink>}
    </> : <button className="primary" onClick={open}>Search titles, actors and directors</button>}
    {filtering && <Filters route={{ ...route, services }} close={() => setFiltering(false)} />}
  </section>;
}
