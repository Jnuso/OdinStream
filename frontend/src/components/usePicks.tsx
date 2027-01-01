import { useMemo, useState } from "react";
import { useAppContext } from "../AppContext";
import { ApiError } from "../data/api";
import { shelvesFor } from "../data/discovery";
import { navigateRoute } from "../data/navigation";
import { usePage } from "../data/usePage";
import { ServicesFilterToggle } from "./ServicesFilter";
import { useServicesFilter } from "./ServicesFilterContext";
import RouteLink from "./RouteLink";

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
  const unavailable = !!message && !pending && !movie.all.length && !tv.all.length;
  return { movie, tv, streaming, loading, pending, unavailable, refresh, toggle, message, page: source.page, preserve, kept };
}
