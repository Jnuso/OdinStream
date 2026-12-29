import { useEffect, useRef, useState } from "react";
import { navigateRoute } from "../data/navigation";
import type { SearchFilter } from "../data/routes";
import { categories, genres, roleFor, useMatchesFor } from "../data/search";
import { formatYear } from "../data/social";
import { kind, titleKey } from "../data/tracking";
import { ActorPortrait } from "./ActorPortrait";
import { useTracking } from "./TrackingContext";
import Modal from "./Modal";
import NavIcon from "./NavIcon";
import Poster from "./Poster";
import RouteLink from "./RouteLink";

export function SearchCategories({ filter, change }: { filter?: SearchFilter; change: (type?: SearchFilter) => void }) {
  return <div className="chips search-categories" role="group" aria-label="Search categories">
    {categories.map(([type, name]) => <button type="button" key={name} aria-pressed={filter === type}
      onClick={() => change(type)}>{name}</button>)}
  </div>;
}

function QuickSearch({ initial, category, close }: { initial: string; category?: SearchFilter; close: () => void }) {
  const tracking = useTracking();
  const [draft, setDraft] = useState(initial);
  const [filter, setFilter] = useState<SearchFilter | undefined>(category === "user" || category === "person" ? undefined : category);
  const [term, setTerm] = useState(initial.trim());
  const input = useRef<HTMLInputElement>(null);
  const text = draft.trim();
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(text), 220);
    return () => clearTimeout(timer);
  }, [text]);
  const matches = useMatchesFor({ name: "search", query: term === text ? term : "", filter });
  const pending = term !== text || matches.loading;
  const people = matches.people.slice(0, matches.titles.length ? 2 : 4);
  const titles = matches.titles.slice(0, 4 - people.length);
  function submit() {
    if (!text) return;
    close();
    navigateRoute({ name: "search", query: text, filter });
  }
  return <Modal label="Quick search" className="search-dialog" onClose={close} initialFocus={input}>
    <form role="search" onSubmit={event => { event.preventDefault(); submit(); }}>
      <label className="search-field">
        <NavIcon name="search" />
        <input ref={input} aria-label="Search movies, TV shows, actors and directors" type="search" maxLength={200} autoComplete="off"
          placeholder="Titles, actors, directors" value={draft} onChange={event => setDraft(event.target.value)} />
      </label>
      <SearchCategories filter={filter} change={setFilter} />
    </form>
    <section className="quick-matches">
      {text && <h2 className="kicker">Top matches</h2>}
      <span role="status" className="muted">{!text ? "Search for a movie, TV show, actor or director."
        : pending && !people.length && !titles.length ? "Searching…"
        : !pending && !matches.failure && !people.length && !titles.length ? "No matches. Try another title or name." : ""}</span>
      {titles.map(title => <button type="button" className="quick-result" key={titleKey(title)} onClick={() => {
        close(); tracking.preview(title);
      }}>
        <Poster name={title.name} posterPath={title.poster_path} />
        <span><strong>{title.name}</strong>
          <small>{[kind(title.media_type), formatYear(title.release_date),
            Object.keys(genres).find(genre => genres[genre].includes(title.genre_ids?.[0] ?? -1))].filter(Boolean).join("  ·  ")}</small>
        </span><span aria-hidden="true">›</span>
      </button>)}
      {people.map(person => {
        const role = roleFor(person, filter);
        return <RouteLink className="quick-result" key={person.id} onClick={close} to={{ name: "cast-crew", id: person.id, role }}>
          <ActorPortrait actor={person} size="w185" />
          <span><strong>{person.name}</strong>
            <small>{[role === "director" ? "Director" : "Actor", person.known_for?.[0]].filter(Boolean).join("  ·  ")}</small>
          </span><span aria-hidden="true">›</span>
        </RouteLink>;
      })}
      {matches.failure && <p role="alert">Couldn’t load {matches.missing}. <button className="link-action"
        onClick={matches.retry}>Retry</button></p>}
    </section>
    {text && <button className="link-action see-results" onClick={submit}>See all results <span aria-hidden="true">›</span></button>}
  </Modal>;
}

export default function SearchEntry({ query, category, onSearch }: {
  query: string; category?: SearchFilter; onSearch: (query: string) => void;
}) {
  const [draft, setDraft] = useState(query);
  const [initial, setInitial] = useState<string>();
  useEffect(() => {
    const dismiss = () => setInitial(undefined);
    window.addEventListener("hashchange", dismiss);
    return () => window.removeEventListener("hashchange", dismiss);
  }, []);
  return <>
    <form className="app-search" role="search" onSubmit={event => {
      event.preventDefault();
      if (draft.trim()) onSearch(draft.trim());
      else setInitial("");
    }}>
      <input id="catalog-query" type="search" aria-label="Search catalog" maxLength={200} autoComplete="off"
        placeholder="Search titles, actors, directors" value={draft} aria-haspopup="dialog"
        onClick={() => setInitial(draft)} onChange={event => { setDraft(event.target.value); setInitial(event.target.value); }} />
      <button type="button" aria-label="Search" id="open-search" aria-haspopup="dialog"
        onClick={() => setInitial(draft)}><NavIcon name="search" /></button>
    </form>
    {initial !== undefined && <QuickSearch initial={initial} category={category}
      close={() => { setInitial(undefined); setDraft(query); }} />}
  </>;
}
