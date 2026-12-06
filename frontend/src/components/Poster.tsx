import { initials } from "../data/social";
import { catalogImageUrl } from "../data/catalogCache";

export default function Poster({
  name,
  posterPath,
  size = "w342",
}: {
  name: string;
  posterPath: string | null;
  size?: "w185" | "w342";
}) {
  if (posterPath) {
    return (
      <img
        className={`poster-image poster-${size}`}
        src={catalogImageUrl(posterPath, size)}
        alt=""
        loading="lazy"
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
