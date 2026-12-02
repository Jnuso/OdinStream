import TitleTile from "./TitleTile";
import LoadError from "./LoadError";
import { useEffect, useState } from "react";
import { cachedCatalog } from "../data/catalogCache";
import type { TitleSummary } from "../data/social";
import Skeleton from "./Skeleton";

export default function Trending() {
  const [items, setItems] = useState<TitleSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    cachedCatalog<{ items: TitleSummary[] }>("/api/catalog/trending")
      .then(data => { if (active) setItems(data.items); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [attempt]);

  return <section id="trending" className="home-trending" aria-labelledby="trending-heading">
    <h2 id="trending-heading">Trending</h2>
    {failed ? <LoadError message="We couldn’t load trending titles."
      retry={() => { setFailed(false); setAttempt(value => value + 1); }} /> : items === null ? <Skeleton label="Loading trending titles…" variant="posters" waking />
      : ([["movie", "Trending movies"], ["tv", "Trending TV"]] as const).map(([type, label]) => {
        const titles = items.filter(item => item.media_type === type);
        return <section className="recommendations" key={type} aria-label={label}>
          <h3>{type === "movie" ? "Movies" : "TV shows"}</h3>
          {titles.length === 0 ? <p className="muted">No trending titles this week.</p> : <div className="catalog-results recommendation-grid">
            {titles.map(item => <TitleTile key={item.id} title={item} size="w342" />)}
          </div>}
        </section>;
      })}
  </section>;
}
