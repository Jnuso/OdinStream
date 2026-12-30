import { api } from "./api";
import { createPageCache } from "./pageCache";
import { publicHomePicks, type MediaType, type Recommendation, type RecommendationPage, type TitleSummary } from "./social";
import { titleKey } from "./tracking";

export function createDiscovery(token: string | null) {
  let page = 1;
  const shelves = new Map<string, ReturnType<typeof createPageCache<RecommendationPage>>>();
  const trending = createPageCache(() => api<{ items: TitleSummary[] }>("/api/catalog/trending"));
  return {
    trending,
    get page() { return page; },
    randomize() {
      const random = crypto.getRandomValues(new Uint32Array(1))[0];
      // Choose a new window, allowing titles from earlier refreshes to resurface.
      page = 1 + ((page + random % 7) % 8);
      return page;
    },
    picks(services: boolean, ranked = false) {
      const base = token ? "/api/me/recommendations" : "/api/catalog/home-picks";
      const query = new URLSearchParams();
      if (token) {
        if (ranked) query.set("limit", "16");
        else query.set("view", "home");
        if (services) query.set("streaming_only", "true");
      }
      if (page > 1 && !ranked) query.set("page", String(page));
      if (!token && !query.size) return publicHomePicks;
      const path = `${base}?${query}`;
      let cache = shelves.get(path);
      if (!cache) {
        cache = createPageCache(() => api<RecommendationPage>(path, token ?? undefined));
        shelves.set(path, cache);
      }
      return cache;
    },
    // Future visits must see updated taste data. A viewer with a preview open
    // can still finish browsing the old batch, including any pending request.
    invalidate() { shelves.clear(); },
  };
}

function explanation(item: Recommendation) {
  if (item.reason_type === "high_rating" && item.reason) return `You rated ${item.reason} highly.`;
  if (item.reason_type === "favorite_title" && item.reason) return `Similar to ${item.reason}, one of your favorites.`;
  if (item.reason_type === "favorite_person" && item.reason) return `${item.reason} is one of your favorite people in film and TV.`;
  if (item.reason_type === "viewing_history") return "Similar to titles you’ve watched recently.";
  if (item.reason_type === "watchlist") return "Related to a title on your watchlist.";
  if (item.reason_type === "genre" && item.reason) return `Matches your interest in ${item.reason.toLowerCase()}.`;
  return undefined;
}

type Shelves = { all: TitleSummary[]; main: TitleSummary[]; gems: TitleSummary[] };

export function shelvesFor(media: MediaType, page?: RecommendationPage, ranked?: RecommendationPage, keep?: Shelves): Shelves {
  const choices = new Map<string, TitleSummary>();
  function add(title: TitleSummary) {
    if (title.media_type === media && !choices.has(titleKey(title))) choices.set(titleKey(title), title);
  }
  for (const item of [...(ranked?.items ?? []), ...(page?.items ?? [])]) {
    add({ ...item, why: explanation(item) });
  }
  const rows = page?.rows?.filter(row => row.media_type === media) ?? [];
  // Interleave genres so the first eight posters don't all come from one row.
  for (let i = 0; i < Math.max(0, ...rows.map(row => row.items.length)); i++) {
    for (const row of rows) {
      const item = row.items[i];
      if (item) add({ ...item, why: row.personal
        ? `${row.genre} matches your viewing history or taste settings.`
        : `Popular in ${row.genre.toLowerCase()} right now.` });
    }
  }
  const all = [...choices.values()];
  const mainCount = Math.min(8, Math.ceil(all.length / 2));
  // Favor well-rated titles with a smaller audience in the second shelf.
  const merit = (item: TitleSummary) => (item.tmdb_vote_average ?? 5)
    - Math.log10(1 + (item.popularity ?? item.vote_count ?? 0)) * 0.65;
  const gems = all.slice(mainCount).sort((a, b) => merit(b) - merit(a));
  const gemCount = Math.min(Math.ceil(gems.length / 2), 16);
  const gemKeys = new Set(gems.slice(0, gemCount).map(titleKey));
  const main = all.filter(item => !gemKeys.has(titleKey(item)));
  const hidden = gems.slice(0, gemCount);
  if (!keep?.all.length) return { all, main, gems: hidden };

  // After someone selects a poster, later results can fill out the shelves
  // but must not move an existing card to a different row or slot.
  const existing = new Set(keep.all.map(titleKey));
  const extra = (item: TitleSummary) => !existing.has(titleKey(item));
  return {
    all: [...keep.all, ...all.filter(extra)],
    main: [...keep.main, ...main.filter(extra)],
    gems: [...keep.gems, ...hidden.filter(extra)],
  };
}
