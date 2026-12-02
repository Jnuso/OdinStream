export type Favorite = {
  id: number;
  name: string;
  media_type?: "movie" | "tv";
  release_date?: string | null;
  poster_path?: string | null;
  profile_path?: string | null;
  known_for_department?: string | null;
  known_for?: string[];
};

export function favoriteKey(item: Favorite) {
  return `${item.media_type ?? "person"}:${item.id}`;
}
import { api } from "./api";


export async function fetchFavorites(token: string, signal?: AbortSignal) {
  const [titles, people] = await Promise.all([
    api<{ items: Favorite[] }>("/api/me/favorite-titles", token, { signal }),
    api<{ items: Favorite[] }>("/api/me/favorite-people", token, { signal }),
  ]);
  return { titles: titles.items, people: people.items };
}
