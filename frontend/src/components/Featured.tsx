import { useEffect, useState } from "react";
import { cachedCatalog } from "../data/catalogCache";
import { formatYear, type MediaType, type TitleSummary } from "../data/social";
import Poster from "./Poster";
import ProviderBadge from "./ProviderBadge";
import Skeleton from "./Skeleton";

export default function Featured({ onOpenTitle }: {
  onOpenTitle: (type: MediaType, id: number) => void;
}) {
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
    {failed ? <div role="alert">
      <p>We couldn’t load trending titles. Please try again.</p>
      <button className="secondary" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>Try again</button>
    </div> : items === null ? <Skeleton label="Loading trending titles…" variant="posters" waking />
      : ([["movie", "Trending movies"], ["tv", "Trending TV"]] as const).map(([type, label]) => {
        const titles = items.filter(item => item.media_type === type);
        return <section className="recommendations" key={type} aria-label={label}>
          <h3>{type === "movie" ? "Movies" : "TV shows"}</h3>
          {titles.length === 0 ? <p className="muted">No trending titles this week.</p> : <div className="discover-results recommendation-grid">
            {titles.map(item => <button className="discover-result" key={item.id} onClick={() => onOpenTitle(type, item.id)}>
              <span className="provider-poster">
                <Poster name={item.name} posterPath={item.poster_path} size="w342" />
                <ProviderBadge mediaType={type} id={item.id} />
              </span>
              <span><strong>{item.name}</strong><small>{formatYear(item.release_date)}</small></span>
            </button>)}
          </div>}
        </section>;
      })}
  </section>;
}
