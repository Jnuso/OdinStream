import { useEffect, useRef, useState } from "react";
import { cachedCatalog } from "../data/catalogCache";
import type { MediaType } from "../data/social";

export default function ProviderBadge({ mediaType, id, providers, inline = false }: {
  mediaType: MediaType; id: number; providers?: string[]; inline?: boolean;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const path = `/api/catalog/${mediaType}/${id}/subscriptions`;
  const [loaded, setLoaded] = useState<{ path: string; providers: string[] }>();

  useEffect(() => {
    const poster = element.current?.parentElement;
    if (providers || !poster || typeof IntersectionObserver === "undefined") return;
    let active = true;
    let requested = false;
    const observer = new IntersectionObserver(entries => {
      if (!active || requested || !entries.some(entry => entry.isIntersecting)) return;
      requested = true;
      observer.disconnect();
      void cachedCatalog<{ items: string[] }>(path)
        .then(data => { if (active) setLoaded({ path, providers: data.items ?? [] }); })
        .catch(() => {});
    });
    observer.observe(poster);
    return () => { active = false; observer.disconnect(); };
  }, [path, providers]);

  const names = providers ?? (loaded?.path === path ? loaded.providers : []);
  const [first, ...others] = names;
  const label = names.join(", ");
  return <span ref={element} className={`provider-badge${inline ? " provider-badge-inline" : ""}${first ? " has-provider" : ""}`}
    title={others.length ? label : undefined}>
    {first && <>
      <span aria-hidden="true">On {first}{others.length > 0 && ` +${others.length}`}</span>
      <span className="sr-only">On {label}</span>
    </>}
  </span>;
}
