import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  avatarColor,
  fetchProfile,
  fetchProfilePosts,
  initials,
  saveProfile,
  setFollow,
  type Post,
  type ProfilePostsPage,
  type Profile as ProfileData,
} from "../data/social";
import PostList from "./PostList";
import { api } from "../data/api";
import Modal from "./Modal";
import ProfileConnections, { type ConnectionDirection } from "./ProfileConnections";
import { ProfileSafetyActions } from "./ProfileSafety";
import "./Profile.css";
import Skeleton from "./Skeleton";
import type { createPageCache } from "../data/pageCache";
import type { ProfileSection } from "../data/navigation";

function canReadPosts(profile: ProfileData, viewerId: string) {
  return profile.can_view_posts ?? (profile.id === viewerId || profile.visibility === "public" || profile.viewer_follows);
}

export default function Profile({
  token,
  viewerId,
  profileId,
  reloadKey,
  onOpenProfile,
  onOpenTitle,
  onEdit,
  onChanged,
  onPostDeleted,
  onOpenAccount,
  onSafetyChanged,
  activeSection = "reviews",
  onSectionChange,
  tastes,
  settings,
  requestCount,
  ownProfile,
}: {
  token: string;
  viewerId: string;
  profileId: string;
  reloadKey: number;
  onOpenProfile: (id: string) => void;
  onOpenTitle: (mediaType: Post["media_type"], tmdbId: number) => void;
  onEdit: (post: Post) => void;
  onChanged: () => void;
  onPostDeleted?: () => void;
  onOpenAccount: () => void;
  onSafetyChanged?: () => void;
  activeSection?: ProfileSection;
  onSectionChange?: (section: ProfileSection) => void;
  tastes?: ReactNode;
  settings?: ReactNode;
  requestCount?: ReactNode;
  ownProfile?: {
    summary: ReturnType<typeof createPageCache<ProfileData>>;
    posts: ReturnType<typeof createPageCache<ProfilePostsPage>>;
  };
}) {
  const target = profileId === "me" ? viewerId : profileId;
  const isSelf = target === viewerId;
  const showReviews = !isSelf || activeSection === "reviews";
  const [profile, setProfile] = useState<ProfileData | null>(() => (isSelf && ownProfile?.summary.peek()) || null);
  const [posts, setPosts] = useState<Post[] | null>(() => (isSelf && ownProfile?.posts.peek()?.items) || null);
  const [nextOffset, setNextOffset] = useState<number | null>(() => isSelf ? ownProfile?.posts.peek()?.next_offset ?? null : null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [pageMessage, setPageMessage] = useState("");
  const [moreError, setMoreError] = useState("");
  const generation = useRef(0);
  const morePending = useRef(false);
  const [loadedFor, setLoadedFor] = useState<{ token: string; target: string; viewerId: string } | null>(() =>
    isSelf && ownProfile?.summary.peek() && ownProfile.posts.peek() ? { token, target, viewerId } : null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [followBusy, setFollowBusy] = useState(false);
  const followPending = useRef(false);
  const [editingTarget, setEditingTarget] = useState<string | null>(null);
  const [connections, setConnections] = useState<{
    token: string; target: string; direction: ConnectionDirection;
  } | null>(null);
  const [picture, setPicture] = useState<{ target: string; url: string } | null>(null);

  useEffect(() => {
    let active = true;
    generation.current += 1;
    morePending.current = false;
    followPending.current = false;
    setLoadingMore(false);
    setFollowBusy(false);
    setRefreshing(true);
    setPageMessage("");
    setMoreError("");
    setError("");
    const request = isSelf && ownProfile
      ? Promise.all([ownProfile.summary.load(), showReviews ? ownProfile.posts.load() : Promise.resolve({ items: [], next_offset: null })])
      : fetchProfile(token, target).then(async data => {
        const page = canReadPosts(data, viewerId) ? await fetchProfilePosts(token, target) : { items: [], next_offset: null };
        return [data, page] as const;
      });
    request
      .then(([data, items]) => {
        if (!active) return;
        setProfile(data);
        setPosts(items.items);
        setNextOffset(items.next_offset);
        setLoadedFor({ token, target, viewerId });
        setRefreshing(false);
      })
      .catch((err) => {
        if (!active) return;
        setRefreshing(false);
        setError(err instanceof Error ? err.message : "The profile could not be loaded.");
      });
    return () => {
      active = false;
      generation.current += 1;
    };
  }, [token, viewerId, target, isSelf, ownProfile, attempt, reloadKey, showReviews]);

  async function loadMore() {
    if (nextOffset === null || refreshing || morePending.current) return;
    const started = generation.current;
    morePending.current = true;
    setLoadingMore(true);
    setMoreError("");
    try {
      const page = await fetchProfilePosts(token, target, nextOffset);
      if (started !== generation.current) return;
      setPosts(previous => {
        const known = new Set((previous ?? []).map(post => post.id));
        return [...(previous ?? []), ...page.items.filter(post => !known.has(post.id))];
      });
      setNextOffset(page.next_offset);
      setPageMessage(page.next_offset === null ? "All reviews loaded." : "More reviews loaded.");
    } catch (err) {
      if (started === generation.current) setMoreError(err instanceof Error ? err.message : "Could not load more reviews.");
    } finally {
      if (started === generation.current) {
        morePending.current = false;
        setLoadingMore(false);
      }
    }
  }

  useEffect(() => {
    let active = true;
    setPicture(null);
    if (loadedFor?.token === token && loadedFor.target === target && profile?.has_picture) {
      api<{ jpeg: string }>(`/api/profiles/${target}/picture`, token)
        .then(({ jpeg }) => active && setPicture({ target, url: `data:image/jpeg;base64,${jpeg}` }))
        .catch(() => {});
    }
    return () => { active = false; };
  }, [loadedFor, profile, target, token]);

  async function toggleFollow() {
    if (!profile || followPending.current) return;
    const started = generation.current;
    followPending.current = true;
    setFollowBusy(true);
    setError("");
    try {
      await setFollow(token, profile.id, !profile.viewer_follows && !profile.viewer_requested);
      if (started !== generation.current) return;
      setAttempt((value) => value + 1);
      onChanged();
    } catch (err) {
      if (started === generation.current) setError(err instanceof Error ? err.message : "The follow could not be saved.");
    } finally {
      if (started === generation.current) {
        followPending.current = false;
        setFollowBusy(false);
      }
    }
  }

  if (error) {
    return (
      <section className="empty">
        <h2>This profile is unavailable.</h2>
        <p>{error}</p>
        <button className="primary" onClick={() => setAttempt((value) => value + 1)}>
          Try again
        </button>
      </section>
    );
  }
  if (!profile || posts === null || loadedFor?.viewerId !== viewerId || loadedFor.target !== target) return <><Skeleton label="Loading profile…" variant="profile" /><Skeleton label="Loading reviews…" variant="posts" count={2} /></>;
  const canViewPosts = canReadPosts(profile, viewerId);
  const canViewConnections = isSelf || profile.visibility === "public";

  return (
    <div className="profile-page">
      <div className={`profile-toolbar${isSelf ? "" : " profile-toolbar-read-only"}`}>
        <span className="desktop-profile-label" aria-hidden="true">Profile</span>
        {isSelf && <button className="secondary" onClick={() => setEditingTarget(target)}>Edit profile</button>}
      </div>
      <section className="profile-header" aria-label={`${profile.display_name} profile`}>
        <span className={`avatar ${avatarColor(profile.id)} large-avatar`}>
          {picture?.target === target ? (
            <img src={picture.url} alt="" onError={() => setPicture(null)} />
          ) : initials(profile.display_name)}
        </span>
        <div className="profile-identity">
          <span className="eyebrow">@{profile.handle}</span>
          <h1>{profile.display_name}</h1>
          {canViewPosts && profile.bio.trim() && <p>{profile.bio}</p>}
        </div>
          {canViewPosts && <div className="profile-stats" aria-label="Profile statistics">
            <span>
              <strong>{profile.post_count}</strong> Posts
            </span>
            {(["followers", "following"] as const).map((direction) => {
              const stat = direction === "followers"
                ? <><strong>{profile.follower_count}</strong> Followers</>
                : <><strong>{profile.following_count}</strong> Following</>;
              return canViewConnections ? (
                <button key={direction} type="button" aria-haspopup="dialog"
                  onClick={() => setConnections({ token, target, direction })}>
                  {stat}
                </button>
              ) : <span key={direction}>{stat}</span>;
            })}
          </div>}
        {!isSelf && (
          <button
            className={profile.viewer_follows || profile.viewer_requested ? "secondary" : "primary"}
            onClick={toggleFollow}
            disabled={followBusy}
          >
            {followBusy ? "Saving…" : profile.viewer_follows ? "Unfollow" : profile.viewer_requested ? "Cancel request" : profile.visibility === "private" ? "Request to follow" : "+ Follow"}
          </button>
        )}
      </section>
      {!isSelf && onSafetyChanged && <ProfileSafetyActions key={`${viewerId}:${target}`} token={token} profileId={target}
        name={profile.display_name} onChanged={onSafetyChanged} onBlocked={() => onOpenProfile("me")} />}
      {isSelf && onSectionChange && <div className="profile-tabs feed-tabs" role="group" aria-label="Profile sections">
        {([["reviews", "Reviews"], ["tastes", "Tastes"], ["settings", "Settings"]] as const).map(([section, label]) =>
          <button key={section} className={activeSection === section ? "active" : ""}
            aria-pressed={activeSection === section} onClick={() => onSectionChange(section)}>
            {label}{section === "settings" && requestCount}
          </button>)}
      </div>}
      {canViewConnections && connections?.target === target && connections.token === token && (
        <ProfileConnections
          token={token}
          profileId={target}
          direction={connections.direction}
          onClose={() => setConnections(null)}
          onOpenProfile={(id) => {
            setConnections(null);
            onOpenProfile(id);
          }}
        />
      )}
      {isSelf && editingTarget === target && (
        <ProfileSettings
          token={token}
          profile={profile}
          onClose={() => setEditingTarget(null)}
          onSaved={() => {
            setEditingTarget(null);
            setAttempt((value) => value + 1);
            onChanged();
          }}
          onOpenAccount={() => { setEditingTarget(null); onOpenAccount(); }}
        />
      )}
      {!showReviews ? (activeSection === "tastes" ? tastes : settings) : <div className="profile-reviews">
        <div className="feed-column">
          {canViewPosts ? <><div className="section-heading">
            <h2>{isSelf ? "Your" : `${profile.display_name.split(" ")[0]}’s`} ratings &amp; reviews</h2>
          </div>
          <PostList
            token={token}
            posts={posts}
            showProfileLink={false}
            viewerId={viewerId}
            onOpenProfile={onOpenProfile}
            onOpenTitle={onOpenTitle}
            onEdit={onEdit}
            onDeleted={() => {
              ownProfile?.posts.invalidate();
              setAttempt((value) => value + 1);
              (onPostDeleted ?? onChanged)();
            }}
            empty={
              <section className="empty">
                <h2>No posts yet.</h2>
                <p>Ratings and reviews will appear here.</p>
              </section>
            }
          />
          {moreError && <p className="form-error" role="alert">{moreError}</p>}
          <span className="sr-only" role="status">{pageMessage}</span>
          {(nextOffset !== null || pageMessage) && <button type="button" className="secondary"
            aria-disabled={loadingMore || refreshing || nextOffset === null}
            onClick={() => void loadMore()}>{loadingMore ? "Loading reviews…" : nextOffset === null ? "All reviews loaded" : moreError ? "Retry loading reviews" : "Load more reviews"}</button>}
          </> : <section className="empty private-profile-notice">
            <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="5" y="10" width="14" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /><path d="M12 14v3" /></svg>
            <h2>This profile is private.</h2>
            <p>{profile.viewer_requested ? "Your follow request is pending approval." : "Request to follow to see their ratings and reviews."}</p>
          </section>}
        </div>
      </div>}
    </div>
  );
}

async function encodeProfilePicture(file: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error("Choose a JPEG, PNG, or WebP image up to 10 MB.");
  }
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("This image could not be opened.");
  });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 192;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not resize the picture.");
    const side = Math.min(image.width, image.height);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 192, 192);
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 192, 192);
    for (const quality of [0.85, 0.65, 0.45]) {
      const jpeg = canvas.toDataURL("image/jpeg", quality).split(",")[1];
      if (jpeg && jpeg.length <= 60000) return jpeg;
    }
    throw new Error("The picture could not be resized. Choose another image.");
  } finally {
    image.close();
  }
}

function ProfileSettings({
  token,
  profile,
  onSaved,
  onOpenAccount,
  onClose,
}: {
  token: string;
  profile: ProfileData;
  onSaved: () => void;
  onOpenAccount: () => void;
  onClose: () => void;
}) {
  const [visibility, setVisibility] = useState(profile.visibility);
  const [privacyMessage, setPrivacyMessage] = useState("");
  const [privacyError, setPrivacyError] = useState("");
  const [privacySaving, setPrivacySaving] = useState(false);
  const [displayName, setDisplayName] = useState(profile.display_name);
  const [handle, setHandle] = useState(profile.handle);
  const [bio, setBio] = useState(profile.bio);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pictureFile, setPictureFile] = useState<File | null>(null);
  const [pictureSaving, setPictureSaving] = useState(false);
  const [pictureError, setPictureError] = useState("");
  const pending = useRef(false);
  const mounted = useRef(true);
  const busy = saving || privacySaving || pictureSaving;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function uploadPicture(event: FormEvent) {
    event.preventDefault();
    if (!pictureFile || pending.current) return;
    pending.current = true;
    setPictureSaving(true);
    setPictureError("");
    try {
      const jpeg = await encodeProfilePicture(pictureFile);
      if (!mounted.current) return;
      await api("/api/me/profile/picture", token, { method: "PUT", body: JSON.stringify({ jpeg }) });
      if (mounted.current) onSaved();
    } catch (err) {
      if (mounted.current) setPictureError(err instanceof Error ? err.message : "The picture could not be uploaded.");
    } finally {
      pending.current = false;
      if (mounted.current) setPictureSaving(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await saveProfile(token, { display_name: displayName, handle, bio });
      if (!mounted.current) return;
      setMessage("Profile saved.");
      onSaved();
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "The profile could not be saved.");
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  async function savePrivacy(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setPrivacySaving(true); setPrivacyError(""); setPrivacyMessage("");
    try {
      await api("/api/me/profile/visibility", token, { method: "PATCH", body: JSON.stringify({ visibility }) });
      if (!mounted.current) return;
      setPrivacyMessage("Privacy saved."); onSaved();
    } catch (err) {
      if (mounted.current) setPrivacyError(err instanceof Error ? err.message : "Could not update privacy.");
    } finally {
      pending.current = false;
      if (mounted.current) setPrivacySaving(false);
    }
  }

  return (
    <Modal label="Edit profile" onClose={onClose} closeDisabled={busy}>
    <section className="profile-editor">
      <h2>Edit profile</h2>
      <p className="muted profile-editor-intro">Make yourself at home. Choose how you appear to other members.</p>
      <form className="account-form" onSubmit={uploadPicture}>
        <label htmlFor="profile-picture">Profile picture</label>
        <input id="profile-picture" type="file" accept="image/jpeg,image/png,image/webp"
          disabled={busy} onChange={(event) => {
            setPictureFile(event.target.files?.[0] ?? null);
            setPictureError("");
          }} />
        <p className="muted small">JPEG, PNG, or WebP up to 10 MB. Visible to members who can open your profile.</p>
        {pictureError && <p className="form-error" role="alert">{pictureError}</p>}
        <button className="secondary" type="submit" disabled={!pictureFile} aria-disabled={busy}>
          {pictureSaving ? "Uploading…" : "Upload picture"}
        </button>
      </form>
      <form onSubmit={submit} className="account-form">
        <label htmlFor="profile-name">Display name</label>
        <input
          id="profile-name"
          disabled={busy}
          value={displayName}
          maxLength={60}
          required
          onChange={(event) => setDisplayName(event.target.value)}
        />
        <label htmlFor="profile-handle">Handle</label>
        <input
          id="profile-handle"
          disabled={busy}
          value={handle}
          maxLength={30}
          required
          pattern="[A-Za-z0-9_.]{3,30}"
          title="3-30 letters, numbers, dots or underscores"
          onChange={(event) => setHandle(event.target.value)}
        />
        <label htmlFor="profile-bio">Bio</label>
        <textarea
          id="profile-bio"
          disabled={busy}
          value={bio}
          maxLength={280}
          rows={3}
          onChange={(event) => setBio(event.target.value)}
        />
        <span className="character-count">{bio.length}/280</span>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        <button className="primary" type="submit" aria-disabled={busy}>
          {saving ? "Saving…" : "Save profile"}
        </button>
        <button className="secondary" type="button" disabled={busy} onClick={onOpenAccount}>
          Manage tastes
        </button>
      </form>
      <form className="account-form" onSubmit={savePrivacy}>
        <label htmlFor="profile-visibility">Profile privacy</label>
        <select id="profile-visibility" value={visibility} disabled={busy} onChange={event => setVisibility(event.target.value as "public" | "private")}>
          <option value="private">Private</option><option value="public">Public</option>
        </select>
        <p className="muted small">Making your profile public automatically approves pending follow requests.</p>
        {privacyError && <p className="form-error" role="alert">{privacyError}</p>}
        {privacyMessage && <p role="status">{privacyMessage}</p>}
        <button type="submit" className="secondary" aria-disabled={busy}>Save privacy</button>
      </form>
    </section>
    </Modal>
  );
}
