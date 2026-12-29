import { initials } from "../data/social";
import { useState } from "react";
import { catalogImageUrl } from "../data/catalogCache";

export default function Poster({
  name,
  posterPath,
  size = "w342",
  priority = false,
}: {
  name: string;
  posterPath: string | null;
  size?: "w185" | "w342";
  priority?: boolean;
}) {
  const [failed, setFailed] = useState<string>();
  if (posterPath && failed !== posterPath) {
    return (
      <img
        className={`poster-image poster-${size}`}
        src={catalogImageUrl(posterPath, size)}
        alt=""
        decoding="async"
        width={size === "w185" ? 185 : 342}
        height={size === "w185" ? 278 : 513}
        loading={priority ? "eager" : "lazy"}
        onError={() => setFailed(posterPath)}
      />
    );
  }
  const label = initials(name);
  return (
    <span className={`poster-fallback poster-${size}`} aria-hidden="true" data-initial={label.slice(0, 1)}>
      <span>{label}</span>
    </span>
  );
}
