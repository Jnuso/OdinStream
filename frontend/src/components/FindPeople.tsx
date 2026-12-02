import { useEffect, useRef, useState } from "react";
import { avatarColor, fetchSuggestedProfiles, initials, setFollow, type Profile } from "../data/social";

export default function FindPeople({ token, onOpenProfile, onChange }: {
  token: string; onOpenProfile: (id: string) => void; onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<Profile[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetchSuggestedProfiles(token).then(items => { if (active) setPeople(items); })
      .catch(() => { if (active) setError("Couldn’t load suggested accounts."); });
    return () => { active = false; };
  }, [open, token, attempt]);

  async function toggleFollow(profile: Profile) {
    if (pending.current) return;
    pending.current = true;
    setBusy(profile.id);
    setError("");
    try {
      await setFollow(token, profile.id, !profile.viewer_follows && !profile.viewer_requested);
      setAttempt(value => value + 1);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The follow could not be saved.");
    } finally { pending.current = false; setBusy(undefined); }
  }

  return <details className="find-people" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Find people to follow</summary>
    {error && <div role="alert"><p className="form-error">{error}</p><button className="text-button" onClick={() => { setError(""); setAttempt(value => value + 1); }}>Try again</button></div>}
    {!people && !error && <p className="muted" role="status">Loading people…</p>}
    {people?.length === 0 && <p className="muted">No suggested accounts yet.</p>}
    {people?.map(profile => <div className="suggested-user" key={profile.id}>
      <button className="author-link" onClick={() => onOpenProfile(profile.id)}>
        <span className={`avatar ${avatarColor(profile.id)}`}>{initials(profile.display_name)}</span>
        <span><strong>{profile.display_name}</strong><small>@{profile.handle}</small></span>
      </button>
      <button className="secondary" disabled={busy !== undefined}
        aria-label={`${profile.viewer_follows ? "Unfollow" : profile.viewer_requested ? "Cancel request for" : "Follow"} ${profile.display_name}`}
        onClick={() => void toggleFollow(profile)}>
        {busy === profile.id ? "Saving…" : profile.viewer_follows ? "Following" : profile.viewer_requested ? "Requested" : "Follow"}
      </button>
    </div>)}
  </details>;
}
