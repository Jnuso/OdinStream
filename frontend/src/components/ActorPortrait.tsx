import { catalogImageUrl } from "../data/catalogCache";
import { initials } from "../data/social";

export type CastCrewMember = { id: number; name: string; profile_path?: string | null; characters?: string[] };

export function ActorPortrait({ actor, size = "w342" }: { actor: CastCrewMember; size?: "w185" | "w342" }) {
  return <span className="title-cast-photo" aria-hidden="true">
    {initials(actor.name)}
    {actor.profile_path && <img key={actor.profile_path} src={catalogImageUrl(actor.profile_path, size)}
      alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} />}
  </span>;
}
