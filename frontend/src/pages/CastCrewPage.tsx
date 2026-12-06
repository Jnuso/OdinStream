import { useEffect, useRef, useState } from "react";
import { api } from "../data/api";
import { cachedCatalog, catalogImageUrl, creditsPath } from "../data/catalogCache";
import { formatYear, initials, type MediaType, type TitleSummary } from "../data/social";
import RouteLink from "../components/RouteLink";
import { goBack } from "../data/navigation";
import Poster from "../components/Poster";
import CatalogImagePreview from "../components/CatalogImagePreview";
import Skeleton from "../components/Skeleton";

type Credit = TitleSummary & { characters: string[]; popularity?: number };
export type CastCrewMember = { id: number; name: string; profile_path?: string | null; characters?: string[] };
export type CreditRole = "acting" | "creator" | "director";
const creditLabels = {
  acting: { credits: "acting credits", back: "cast" },
  creator: { credits: "creator credits", back: "creators" },
  director: { credits: "directing credits", back: "directors" },
};
type Profile = CastCrewMember & { biography: string | null; birthday: string | null; deathday: string | null; place_of_birth: string | null };
const PAGE_SIZE = 12;

function ageOn(birthday: string | null, deathday: string | null) {
  if (!birthday || !/^\d{4}-\d{2}-\d{2}$/.test(birthday)) return null;
  const end = deathday ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || end < birthday) return null;
  return Number(end.slice(0, 4)) - Number(birthday.slice(0, 4)) - Number(end.slice(5) < birthday.slice(5));
}

export function ActorPortrait({ actor, size = "w342" }: { actor: CastCrewMember; size?: "w185" | "w342" }) {
  return <span className="title-cast-photo" aria-hidden="true">
    {initials(actor.name)}
    {actor.profile_path && <img key={actor.profile_path} src={catalogImageUrl(actor.profile_path, size)}
      alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} />}
  </span>;
}

export default function CastCrewPage({ id, role, token, onFavoriteChange }: {
  id: number;
  role: CreditRole;
  token?: string | null;
  onFavoriteChange?: () => void;
}) {
  const [credits, setCredits] = useState<Credit[] | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [profile, setProfile] = useState<Profile | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<MediaType | "all">("all");
  const [favorite, setFavorite] = useState<{ token: string; value: boolean } | null>(null);
  const [favoriteError, setFavoriteError] = useState<{ token: string; message: string } | null>(null);
  const [favoriteRetry, setFavoriteRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [signInHint, setSignInHint] = useState(false);
  const favoritePath = `/api/me/favorite-people/${id}`;
  const mounted = useRef(true);
  const pending = useRef(false);
  const scope = useRef({ token, favoritePath });
  const labels = creditLabels[role];
  const personCredits = creditsPath(id, role);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    cachedCatalog<{ items: Credit[] }>(personCredits)
      .then(data => { if (active) setCredits(data.items); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [personCredits, retry]);

  useEffect(() => {
    let active = true;
    cachedCatalog<Profile>(`/api/catalog/people/${id}`)
      .then(data => { if (active && data.id === id) setProfile(data); })
      .catch(() => {});
    return () => { active = false; };
  }, [id]);

  useEffect(() => {
    scope.current = { token, favoritePath };
    if (!token) return;
    const request = new AbortController();
    api<{ favorited: boolean }>(favoritePath, token, { signal: request.signal })
      .then(data => { if (!request.signal.aborted) setFavorite({ token, value: data.favorited }); })
      .catch(() => {
        if (!request.signal.aborted) setFavoriteError({ token, message: "Couldn’t check favorite status." });
      });
    return () => request.abort();
  }, [favoritePath, token, favoriteRetry]);

  const isFavorite = favorite?.token === token ? favorite?.value : undefined;
  const currentError = favoriteError?.token === token ? favoriteError?.message : undefined;

  async function toggleFavorite() {
    if (!token) { setSignInHint(true); return; }
    if (isFavorite === undefined || pending.current) return;
    pending.current = true;
    setSaving(true);
    setFavoriteError(null);
    try {
      await api(favoritePath, token, { method: isFavorite ? "DELETE" : "PUT" });
      onFavoriteChange?.();
      if (!mounted.current || scope.current.favoritePath !== favoritePath) return;
      if (scope.current.token === token) setFavorite({ token, value: !isFavorite });
      else setFavoriteRetry(value => value + 1);
    } catch {
      if (mounted.current) setFavoriteError({ token, message: "Couldn’t update favorites. Try again." });
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  const otherCredits = credits;
  const featured = [...(otherCredits ?? [])].sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).slice(0, 4);
  const filtered = otherCredits?.filter(credit => filter === "all" || credit.media_type === filter);
  const biography = profile?.biography?.trim();
  const age = profile ? ageOn(profile.birthday, profile.deathday) : null;
  const facts = [
    age === null ? "" : profile?.deathday ? `Age at death: ${age}` : `Age ${age}`,
    profile?.place_of_birth ? `Born in ${profile.place_of_birth}` : "",
  ].filter(Boolean);
  const name = profile?.name ?? "Cast & crew";
  useEffect(() => {
    if (!profile) return;
    document.title = `${profile.name} · OdinStream`;
    heading.current?.focus({ preventScroll: true });
    return () => { document.title = "OdinStream"; };
  }, [profile]);

  return (
    <section aria-label={`${name} ${labels.credits}`} className="title-page actor-credits">
      <button className="actor-back secondary" onClick={goBack}>Back</button>
      <div className="actor-profile">
        {profile && <CatalogImagePreview name={profile.name} path={profile.profile_path} kind="portrait">
          <ActorPortrait actor={profile} />
        </CatalogImagePreview>}
        <div className="actor-overview">
          <div className="actor-heading">
            <h1 ref={heading} tabIndex={-1}>{name}</h1>
            <button className={`actor-favorite secondary${isFavorite ? " is-favorite" : ""}`}
              aria-pressed={!!isFavorite} disabled={!!token && isFavorite === undefined && !saving} aria-disabled={saving || (!!token && isFavorite === undefined)}
              onClick={() => void toggleFavorite()}>
              <span aria-hidden="true">{isFavorite ? "♥" : "♡"}</span> {isFavorite ? "Favorited" : "Favorite"}
            </button>
          </div>
          {facts.length > 0 && <p className="muted">{facts.join(" · ")}</p>}
          {signInHint && !token && <p role="status">Sign in to save favorite cast and crew.</p>}
          {currentError && <p className="form-error" role="alert">{currentError} {isFavorite === undefined &&
            <button className="secondary" onClick={() => { setFavoriteError(null); setFavoriteRetry(value => value + 1); }}>Retry</button>}</p>}
          {biography && <p className="actor-bio">{expanded || biography.length <= 300 ? biography : `${biography.slice(0, 300).trimEnd()}…`}
            {biography.length > 300 && <button className="actor-read-more" aria-expanded={expanded}
              onClick={() => setExpanded(value => !value)}>{expanded ? "Read less" : "Read more"}</button>}</p>}
          {featured.length > 0 && <section className="actor-featured">
            <h3>Selected credits</h3>
            <ul className="title-cast-list">
              {featured.map(credit => <li key={`${credit.media_type}:${credit.id}`}>
                <RouteLink className="title-cast-card" to={{ name: "title", mediaType: credit.media_type, id: credit.id }}>
                  <Poster name={credit.name} posterPath={credit.poster_path} size="w185" />
                  <strong>{credit.name}</strong>
                </RouteLink>
              </li>)}
            </ul>
          </section>}
        </div>
      </div>
      <h3 className="actor-filmography-title">{role === "acting" ? "Filmography" : role === "creator" ? "Created by" : "Directed by"}</h3>
      {error ? (
        <>
          <p className="form-error" role="alert">Couldn’t load {labels.credits}.</p>
          <button className="secondary" onClick={() => { setError(false); setRetry(value => value + 1); }}>Try again</button>
        </>
      ) : !filtered ? <Skeleton label={`Loading ${labels.credits}…`} variant="rows" count={3} />
        : otherCredits?.length === 0 ? <p className="muted">No other {labels.credits} available.</p>
        : (
          <>
            <div className="actor-filters" role="group" aria-label={`Filter ${labels.credits}`}>
              {([["all", "All"], ["movie", "Movies"], ["tv", "TV"]] as const).map(([value, label]) =>
                <button key={value} className="secondary" aria-pressed={filter === value}
                  onClick={() => { setFilter(value); setVisibleCount(PAGE_SIZE); }}>{label}</button>)}
            </div>
            {filtered.length === 0 && <p className="muted">No credits in this category.</p>}
            <ul className="actor-filmography">
              {filtered.slice(0, visibleCount).map(credit => (
                <li key={`${credit.media_type}:${credit.id}`}>
                  <RouteLink className="actor-credit-row" to={{ name: "title", mediaType: credit.media_type, id: credit.id }}>
                    <Poster name={credit.name} posterPath={credit.poster_path} size="w185" />
                    <strong>{credit.name}</strong>
                    <span className="muted">{[credit.media_type === "tv" ? "TV show" : "Movie", formatYear(credit.release_date)].filter(Boolean).join(" · ")}</span>
                    {credit.characters.length > 0 && <span>{credit.characters.join(", ")}</span>}
                  </RouteLink>
                </li>
              ))}
            </ul>
            {filtered.length > visibleCount && (
              <button className="secondary" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>Show more credits</button>
            )}
          </>
        )}
    </section>
  );
}
