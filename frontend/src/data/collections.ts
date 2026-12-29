import type { LibraryRoute } from "./routes";
import { asTitle, type LibraryItem } from "./tracking";

export function collectionItems(items: LibraryItem[], route: LibraryRoute) {
  const { media, status, hidden, q, unrated } = route;
  const sort = route.sort || (status === "ratings" && !unrated ? "rating" : "recent");
  const query = q?.trim().toLowerCase();
  function visible(item: LibraryItem) {
    if (media && item.media_type !== media) return false;
    if (query && !asTitle(item).name.toLowerCase().includes(query)) return false;
    if (status === "watchlist") return !!item.queued_at;
    if (status === "favorites") return !!item.favorite_at;
    if (status === "ratings") return unrated ? item.plays > 0 && item.rating == null : item.rating != null;
    if (hidden) return item.status === "dropped";
    return item.plays > 0 || item.status === "completed" || item.status === "watched";
  }
  function timestamp(item: LibraryItem) {
    const date = status === "watchlist" ? item.queued_at : status === "favorites" ? item.favorite_at :
      status === "ratings" && !unrated ? item.rated_at : item.last_activity;
    return Date.parse(date || item.updated_at || "") || 0;
  }
  return items.filter(visible).sort((a, b) => {
    if (sort === "name") return asTitle(a).name.localeCompare(asTitle(b).name);
    if (sort === "rating" && a.rating !== b.rating) return (b.rating ?? 0) - (a.rating ?? 0);
    return (sort === "oldest" ? 1 : -1) * (timestamp(a) - timestamp(b));
  });
}
