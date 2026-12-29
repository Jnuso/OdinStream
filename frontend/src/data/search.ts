import { useAppContext } from "../AppContext";
import { api } from "./api";
import { createPageGroup } from "./pageCache";
import { usePage } from "./usePage";
import type { SearchFilter, SearchRoute } from "./routes";
import type { TitleSummary } from "./social";

export type Person = {
  id: number; name: string; known_for_department?: string; profile_path: string | null; known_for?: string[];
};
export type Matches<T> = { items: T[]; page: number; total_pages: number; incomplete?: boolean };
export const categories = [
  [undefined, "All"], ["movie", "Movies"], ["tv", "TV shows"], ["actor", "Actors"], ["director", "Directors"],
] as const;
export const genres: Record<string, number[]> = {
  Action: [28, 10759], Adventure: [12, 10759], Animation: [16], Comedy: [35], Crime: [80],
  Documentary: [99], Drama: [18], Family: [10751], Fantasy: [14, 10765], History: [36], Horror: [27],
  Kids: [10762], Music: [10402], Mystery: [9648], News: [10763], Reality: [10764], Romance: [10749],
  "Sci-fi": [878, 10765], Soap: [10766], Talk: [10767], Thriller: [53], "TV movie": [10770],
  War: [10752, 10768], Western: [37],
};

export function titleFits(item: TitleSummary, { genre, year }: Pick<SearchRoute, "genre" | "year">) {
  if (genre && (!Object.hasOwn(genres, genre) || !genres[genre].some(id => item.genre_ids?.includes(id)))) return false;
  if (year) {
    const [from, to = from] = year.split("-").map(Number);
    const released = Number(item.release_date?.slice(0, 4));
    if (!released || released < from || released > to) return false;
  }
  return true;
}

export function roleFor(person: Person, filter?: SearchFilter) {
  return filter === "director" || filter !== "actor" && person.known_for_department === "Directing" ? "director" : "acting";
}

export function searchPaths({ query, filter, page, services }: SearchRoute) {
  const params = new URLSearchParams({ query: query.trim(), page: String(page ?? 1) });
  const peopleOnly = filter === "person" || filter === "actor" || filter === "director";
  const people = new URLSearchParams(params);
  if (filter === "actor" || filter === "director") people.set("role", filter === "actor" ? "acting" : "director");
  if (filter === "movie" || filter === "tv") params.set("media_type", filter);
  return {
    titles: peopleOnly || !query.trim() ? undefined : `/api/${services ? "me/" : ""}catalog/search?${params}`,
    people: filter && !peopleOnly || !query.trim() ? undefined : `/api/catalog/people/search?${people}`,
  };
}

// Query text and service filters belong to the current session. Sharing these
// short-lived pages avoids repeating quick-search work on the results page.
export function createSearchCache(token: string | null) {
  const titles = createPageGroup(path =>
    api<Matches<TitleSummary>>(path, path.startsWith("/api/me/") ? token ?? undefined : undefined), 24);
  const people = createPageGroup(path => api<Matches<Person>>(path), 24);
  return { titles: titles.get, people: people.get, invalidate: titles.invalidate };
}

export function useMatchesFor(route: SearchRoute) {
  const { token, caches } = useAppContext();
  const paths = searchPaths({ ...route, services: !!token && !!route.services });
  const titles = usePage(paths.titles ? caches.search.titles(paths.titles) : undefined, 0, false);
  const people = usePage(paths.people ? caches.search.people(paths.people) : undefined, 0, false);
  const filter = route.filter;
  const incomplete = people.data?.incomplete;
  return {
    titles: (titles.data?.items ?? []).filter(item => titleFits(item, route)),
    people: (people.data?.items ?? []).filter(person => filter === "person" || filter === "actor" || filter === "director" ||
      person.known_for_department === "Acting" || person.known_for_department === "Directing"),
    loading: titles.loading || people.loading,
    pages: Math.min(500, Math.max(titles.data?.total_pages ?? 0, people.data?.total_pages ?? 0)),
    failure: titles.error || people.error || incomplete,
    missing: titles.error && (people.error || incomplete) ? "results" : titles.error ? "titles" :
      incomplete ? "some credits" : "cast and crew",
    retry() {
      if (titles.error) titles.retry();
      if (people.error || incomplete) people.retry();
    },
  };
}
