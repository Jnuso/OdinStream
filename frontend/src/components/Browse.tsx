import type { MediaType, TitleSummary } from "../data/social";
import { titleKey } from "../data/tracking";
import MediaCard from "./MediaCard";
import Skeleton from "./Skeleton";

export function PosterShelf({ items, label, grid = false, loading = false, variant = "compact", eager = false, waking = false }: {
  items: TitleSummary[]; label: string; grid?: boolean; loading?: boolean;
  variant?: "compact" | "label" | "art" | "personal" | "watchlist"; eager?: boolean; waking?: boolean;
}) {
  if (loading && !items.length) return <Skeleton label={`Loading ${label}…`} variant="posters" count={8} waking={waking} />;
  if (!items.length) return <p className="quiet-state">No matching titles yet.</p>;
  return <div className={`${grid ? "media-grid" : "media-shelf"}${variant === "label" ? " labeled" : ""}`}
    role="group" aria-label={label} tabIndex={grid ? undefined : 0}>
    {items.map((title, index) => <MediaCard key={titleKey(title)} title={title} variant={variant} priority={eager && index < 4} />)}
  </div>;
}

export function MediaFilters({ value, change }: { value?: MediaType; change: (media?: MediaType) => void }) {
  return <div className="chips" role="group" aria-label="Title type">
    {([undefined, "movie", "tv"] as const).map((type, i) =>
      <button type="button" key={i} aria-pressed={value === type}
        onClick={() => change(type)}>{["All", "Movies", "TV shows"][i]}</button>)}
  </div>;
}
