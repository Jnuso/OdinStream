import type { ReactNode } from "react";
import { catalogImageUrl } from "../data/catalogCache";
import ImagePreview from "./ImagePreview";

export default function CatalogImagePreview({ name, path, kind, children }: {
  name: string;
  path?: string | null;
  kind: "poster" | "portrait";
  children: ReactNode;
}) {
  if (!path) return children;

  return <ImagePreview label={`${name} ${kind}`} src={catalogImageUrl(path, kind === "poster" ? "w780" : "h632")}
    fallbackSrc={catalogImageUrl(path, "w342")}>{children}</ImagePreview>;
}
