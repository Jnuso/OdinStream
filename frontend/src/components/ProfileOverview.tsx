import { useEffect, useState } from "react";
import { favoriteKey, fetchFavorites, type Favorite } from "../data/favorites";
import type { createPageCache } from "../data/pageCache";
import type { MediaType } from "../data/social";
import type { StatsPage } from "../data/viewingStats";
import ActorCredits, { ActorPortrait } from "./ActorCredits";
import Poster from "./Poster";

const favoriteLimit = 4;

export function ProfileFavorites({ token, version, onManage, onOpenTitle, onChanged }: {
  token: string;
  version: number;
  onManage: () => void;
  onOpenTitle: (type: MediaType, id: number) => void;
  onChanged: () => void;
}) {
  const [favorites, setFavorites] = useState<Favorite[]>();
  const [selected, setSelected] = useState<Favorite | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void fetchFavorites(token, controller.signal).then(({ titles, people }) => {
      if (controller.signal.aborted) return;
      const titleCount = favoriteLimit - Math.min(people.length, favoriteLimit / 2);
      const recentTitles = titles.slice(0, titleCount);
      setFavorites([...recentTitles, ...people.slice(0, favoriteLimit - recentTitles.length)]);
      setError(false);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [token, version, attempt]);

  return <section className="profile-panel" aria-labelledby="profile-favorites-heading">
    <div className="profile-panel-heading">
      <h2 id="profile-favorites-heading">Favorites</h2>
      <button className="text-button" onClick={onManage}>Manage favorites</button>
    </div>
    {error && <p className="form-error" role="alert">Couldn’t load your favorites.{" "}
      <button className="text-button" onClick={() => { setError(false); setAttempt(value => value + 1); }}>Retry</button>
    </p>}
    {!favorites && !error && <p className="muted" role="status">Loading favorites…</p>}
    {favorites?.length === 0 && <p className="muted">Add movies, shows, actors, or directors to see them here.</p>}
    {!!favorites?.length && <ul className="profile-favorites">
      {favorites.map(item => {
        const mediaType = item.media_type;
        return <li key={favoriteKey(item)}>
          <button type="button" onClick={() => mediaType ? onOpenTitle(mediaType, item.id) : setSelected(item)}>
            {mediaType ? <Poster name={item.name} posterPath={item.poster_path ?? null} size="w185" />
              : <ActorPortrait actor={item} size="w185" />}
            <span><strong>{item.name}</strong><small>{mediaType === "movie" ? "Movie" : mediaType === "tv" ? "TV show" : "Person"}</small></span>
          </button>
        </li>;
      })}
    </ul>}
    {selected && <ActorCredits key={selected.id} actor={selected} token={token}
      onFavoriteChange={onChanged} onClose={() => setSelected(null)} onOpenTitle={onOpenTitle} />}
  </section>;
}

export function ProfileWatchSummary({ cache, onOpenStats }: {
  cache: ReturnType<typeof createPageCache<StatsPage>>; onOpenStats: () => void;
}) {
  const [stats, setStats] = useState(() => cache.peek());
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void cache.load().then(data => {
      if (active) { setStats(data); setError(false); }
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [cache]);

  return <section className="profile-panel profile-watch-summary" aria-labelledby="profile-watch-heading">
    <div className="profile-panel-heading">
      <h2 id="profile-watch-heading">Watch summary</h2>
      <button className="text-button" onClick={onOpenStats}>View stats</button>
    </div>
    {error && <p className="muted">Viewing totals are temporarily unavailable.</p>}
    {!stats && !error && <p className="muted" role="status">Loading viewing totals…</p>}
    {stats && <dl className="profile-watch-totals">
      <div><dt>Movies watched</dt><dd>{stats.movies}</dd></div>
      <div><dt>Shows watched</dt><dd>{stats.shows}</dd></div>
    </dl>}
  </section>;
}
