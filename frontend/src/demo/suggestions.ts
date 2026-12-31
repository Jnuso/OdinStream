import type { Recommendation, RecommendationPage } from "../data/social";
import { catalog, onServices, preferences, type Sample } from "./catalog";
import { collection, lookup, type Journal } from "./journal";

// Small, local analogue of the server ranker. Reasons always come from the displayed sample library.
function match(title: Sample, library: ReturnType<typeof collection>) {
  let reason: Recommendation["reason"] = null;
  let reason_type: Recommendation["reason_type"] = null;
  let weight = 0;
  const positive = (points: number, type: Recommendation["reason_type"], label: string | null = null) => {
    if (points > weight) { weight = points; reason_type = type; reason = label; }
  };
  if (preferences.favorite_genres.includes(title.genre)) positive(1, "genre", title.genre);
  let penalty = 0;
  for (const item of library) {
    if (lookup(item.id).genre !== title.genre) continue;
    if (item.rating != null) {
      if (item.rating >= 8) positive(item.rating, "high_rating", item.name);
      else if (item.rating >= 6) positive(2, "genre", title.genre);
      else if (item.rating <= 4) penalty += 3;
    } else if (item.favorite_at) positive(7, "favorite_title", item.name);
    else if (item.plays) positive(3, "viewing_history");
    else if (item.queued_at) positive(1.5, "watchlist");
  }
  const item: Recommendation = { ...title, reason, reason_type, subscription_providers: [title.service] };
  return { item, weight: weight - penalty };
}

export function suggestions(state: Journal, params: URLSearchParams): RecommendationPage {
  const library = collection(state);
  const page = Number(params.get("page")) || 1;
  const ranked = params.has("limit");
  const items: Recommendation[] = [];
  for (const media of ["movie", "tv"]) {
    const rows = catalog.filter(t => t.media_type === media && (!params.has("streaming_only") || onServices(t))
      && !library.some(item => t.id === item.id && (item.plays || item.queued_at || item.favorite_at || item.rating)))
      .map(t => match(t, library)).sort((a, b) => b.weight - a.weight);
    const offset = ((page - 1) * 5) % (rows.length || 1);
    const chosen = ranked ? rows.slice(0, 3) : [...rows.slice(offset), ...rows.slice(0, offset)];
    items.push(...chosen.map(row => row.item));
  }
  return { items, basis: "sample" };
}
