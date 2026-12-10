import TitleTile from "./TitleTile";
import LoadError from "./LoadError";
import { useEffect, useId, useRef, useState } from "react";
import { cachedCatalog } from "../data/catalogCache";
import type { TitleSummary } from "../data/social";
import Skeleton from "./Skeleton";

function TrendingRow({ titles, label }: { titles: TitleSummary[]; label: string }) {
  const row = useRef<HTMLDivElement>(null);
  const rowId = useId();
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const track = row.current;
    if (!track) return;

    const updateControls = () => {
      setCanScrollLeft(track.scrollLeft > 1);
      setCanScrollRight(track.scrollWidth - track.clientWidth - track.scrollLeft > 1);
    };

    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(updateControls);
    observer?.observe(track);
    track.addEventListener("scroll", updateControls, { passive: true });
    updateControls();

    return () => {
      observer?.disconnect();
      track.removeEventListener("scroll", updateControls);
    };
  }, [titles.length]);

  function scroll(direction: -1 | 1) {
    const track = row.current;
    if (!track || !(direction === -1 ? canScrollLeft : canScrollRight)) return;
    track.scrollBy({ left: direction * track.clientWidth * 0.85 });
  }

  return <div className="trending-row">
    {(canScrollLeft || canScrollRight) && <>
      <button type="button" className="trending-scroll trending-scroll-left" aria-label={`Scroll ${label.toLowerCase()} left`}
        aria-controls={rowId} aria-disabled={!canScrollLeft} tabIndex={canScrollLeft ? 0 : -1} onClick={() => scroll(-1)} />
      <button type="button" className="trending-scroll trending-scroll-right" aria-label={`Scroll ${label.toLowerCase()} right`}
        aria-controls={rowId} aria-disabled={!canScrollRight} tabIndex={canScrollRight ? 0 : -1} onClick={() => scroll(1)} />
    </>}
    <div ref={row} id={rowId} className="catalog-results recommendation-grid">
      {titles.map(item => <TitleTile key={item.id} title={item} size="w342" />)}
    </div>
  </div>;
}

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
          {titles.length === 0 ? <p className="muted">No trending titles this week.</p> : <TrendingRow titles={titles} label={label} />}
        </section>;
      })}
  </section>;
}
