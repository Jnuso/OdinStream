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
  const [refreshing, setRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const pending = useRef(false);
  const reading = useRef(false);
  const summary = useRef<HTMLElement>(null);
  const retry = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    reading.current = true;
    fetchSuggestedProfiles(token).then(items => {
      if (active) {
        if (retry.current === document.activeElement) summary.current?.focus();
        setPeople(items); setError(""); setLoadFailed(false);
      }
    }).catch(() => {
      if (active) { setError("Couldn’t load suggested accounts."); setLoadFailed(true); }
    }).finally(() => {
      if (active) { reading.current = false; setRefreshing(false); }
    });
    return () => { active = false; reading.current = false; };
  }, [open, token, attempt]);

  async function toggleFollow(profile: Profile) {
    if (pending.current || reading.current || loadFailed) return;
    pending.current = true;
    setBusy(profile.id);
    setError("");
    try {
      await setFollow(token, profile.id, !profile.viewer_follows && !profile.viewer_requested);
      reading.current = true;
      setRefreshing(true);
      setAttempt(value => value + 1);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The follow could not be saved.");
    } finally { pending.current = false; setBusy(undefined); }
  }

  return <details className="find-people" onToggle={event => {
    const next = event.currentTarget.open;
    if (next !== open) { setOpen(next); if (next) setRefreshing(true); }
  }}>
    <summary ref={summary}>Find people to follow</summary>
    {error && <div role="alert"><p className="form-error">{error}</p><button ref={retry} className="text-button" aria-disabled={refreshing || busy !== undefined} onClick={() => {
      if (refreshing || busy !== undefined) return;
      setRefreshing(true); setAttempt(value => value + 1);
    }}>Try again</button></div>}
    {people && refreshing && <p className="muted" role="status">Refreshing people…</p>}
    {!people && !error && <p className="muted" role="status">Loading people…</p>}
    {people?.length === 0 && <p className="muted">No suggested accounts yet.</p>}
    {people?.map(profile => <div className="suggested-user" key={profile.id}>
      <button className="author-link" onClick={() => onOpenProfile(profile.id)}>
        <span className={`avatar ${avatarColor(profile.id)}`}>{initials(profile.display_name)}</span>
        <span><strong>{profile.display_name}</strong><small>@{profile.handle}</small></span>
      </button>
      <button className="secondary" aria-disabled={busy !== undefined || refreshing || loadFailed}
        aria-label={`${profile.viewer_follows ? "Unfollow" : profile.viewer_requested ? "Cancel request for" : "Follow"} ${profile.display_name}`}
        onClick={() => void toggleFollow(profile)}>
        {busy === profile.id ? "Saving…" : profile.viewer_follows ? "Following" : profile.viewer_requested ? "Requested" : "Follow"}
      </button>
    </div>)}
  </details>;
}
