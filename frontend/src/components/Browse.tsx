import { useMemo, useState } from "react";
import { useAppContext } from "../AppContext";
import { ApiError } from "../data/api";
import { shelvesFor } from "../data/discovery";
import { navigateRoute } from "../data/navigation";
import type { MediaType, TitleSummary } from "../data/social";
import { titleKey } from "../data/tracking";
import { usePage } from "../data/usePage";
import { ServicesFilterToggle, useServicesFilter } from "./ServicesFilter";
import RouteLink from "./RouteLink";
import MediaCard from "./MediaCard";
import Skeleton from "./Skeleton";

type Discovery = ReturnType<typeof useAppContext>["caches"]["discovery"];
type Selection = {
  source: Discovery;
  page: number;
  streaming: boolean;
  base: ReturnType<Discovery["picks"]>;
  ranked?: ReturnType<Discovery["picks"]>;
  movie: ReturnType<typeof shelvesFor>;
  tv: ReturnType<typeof shelvesFor>;
};

export function usePicks() {
  const { token, caches } = useAppContext();
  const services = useServicesFilter();
  const streaming = !!token && !!services?.enabled;
  const ready = !token || services?.ready !== false;
  const source = caches.discovery;
  const [, setPage] = useState(source.page);
  const [selection, setSelection] = useState<Selection>();
  const kept = selection?.source === source && selection.page === source.page && selection.streaming === streaming
    ? selection : undefined;
  const home = ready ? kept?.base ?? source.picks(streaming) : undefined;
  const ranked = ready && token ? kept?.ranked ?? source.picks(streaming, true) : undefined;
  const base = usePage(home, 0, !kept);
  const personal = usePage(ranked, 0, !kept);
  const rotation = source.rotation?.streaming === streaming ? source.rotation : undefined;
  // Avoid flashing the old personalized picks while waiting for the new catalog window.
  const matches = rotation && base.loading ? undefined : personal.data;
  const movie = useMemo(() => shelvesFor("movie", base.data, matches, kept?.movie, rotation), [base.data, matches, kept, rotation]);
  const tv = useMemo(() => shelvesFor("tv", base.data, matches, kept?.tv, rotation), [base.data, matches, kept, rotation]);
  const needsServices = base.error instanceof ApiError && base.error.code === "no_streaming_services";
  const incomplete = base.data?.availability_incomplete || base.data?.incomplete ||
    personal.data?.availability_incomplete || personal.data?.incomplete || !!personal.error && !!base.data;
  const pending = !ready || base.loading || personal.loading;
  const loading = pending && !movie.all.length && !tv.all.length;
  function preserve() {
    if (!kept && home && (movie.all.length || tv.all.length)) {
      setSelection({ source, page: source.page, streaming, base: home, ranked, movie, tv });
    }
  }
  function refresh() { setSelection(undefined); setPage(source.randomize([movie, tv], streaming)); }
  function retry() { setSelection(undefined); base.retry(); personal.retry(); }
  const toggle = token ? <ServicesFilterToggle compact enabled={streaming}
    onChange={value => { setSelection(undefined); services?.setEnabled(value); }} />
    : <button className="secondary" onClick={() => navigateRoute({ name: "account" })}>Sign in for Picks</button>;
  const message = needsServices ? <p className="quiet-state" role="status">Choose your streaming services to use this filter.{" "}
    <RouteLink className="link-action" to={{ name: "profile", id: "me", section: "settings", settingsSection: "taste" }}>Choose services</RouteLink>
  </p> : base.error || incomplete ? <p role="alert" className="quiet-state">
    {incomplete ? "Some picks couldn’t load." : base.error?.message || "Picks are unavailable."}{" "}
    <button className="link-action" onClick={retry}>Retry picks</button></p> : null;
  return { movie, tv, streaming, loading, pending, refresh, toggle, message, page: source.page, preserve, kept };
}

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
