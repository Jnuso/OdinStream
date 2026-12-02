import type { ReactNode } from "react";
import { formatYear, type TitleSummary } from "../data/social";
import Poster from "./Poster";
import ProviderBadge from "./ProviderBadge";
import RouteLink from "./RouteLink";

export default function TitleTile({ title, providers, inlineProvider, size = "w185", children }: {
  title: TitleSummary;
  providers?: string[];
  inlineProvider?: boolean;
  size?: "w185" | "w342";
  children?: ReactNode;
}) {
  const badge = <ProviderBadge mediaType={title.media_type} id={title.id} providers={providers} inline={inlineProvider} />;
  const year = formatYear(title.release_date);
  return <RouteLink className="catalog-result" to={{ name: "title", mediaType: title.media_type, id: title.id }}>
    <span className="provider-poster">
      <Poster name={title.name} posterPath={title.poster_path} size={size} />
      {!inlineProvider && badge}
    </span>
    <span>
      <strong>{title.name}</strong>
      <small>{title.media_type === "tv" ? "TV show" : "Movie"}{year && ` · ${year}`}</small>
      {inlineProvider && badge}
      {children}
    </span>
  </RouteLink>;
}
