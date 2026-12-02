import { useEffect, useState, type ReactNode } from "react";
import {
  avatarColor,
  fetchProfile,
  fetchProfilePosts,
  initials,
  setFollow,
  type Post,
  type Profile as ProfileData,
} from "../data/social";
import PostList from "./PostList";
import { api } from "../data/api";
import ProfileConnections, { type ConnectionDirection } from "./ProfileConnections";
import { ProfileSafetyActions } from "./ProfileSafety";
import "./Profile.css";
import Skeleton from "./Skeleton";
import type { createPageCache } from "../data/pageCache";
import type { ProfileSection, ProfileSettingsSection } from "../data/navigation";
import { ProfileEditor, ProfileSettings, type ProfileSettingsPanels } from "./ProfileSettings";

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
  onSafetyChanged,
  activeSection = "overview",
  settingsSection,
  onSectionChange,
  favorites,
  watchSummary,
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
  onSafetyChanged?: () => void;
  activeSection?: ProfileSection;
  settingsSection?: ProfileSettingsSection;
  onSectionChange?: (section: ProfileSection, panel?: ProfileSettingsSection) => void;
  favorites?: ReactNode;
  watchSummary?: ReactNode;
  settings?: ProfileSettingsPanels;
  requestCount?: ReactNode;
  ownProfile?: {
    summary: ReturnType<typeof createPageCache<ProfileData>>;
    posts: ReturnType<typeof createPageCache<Post[]>>;
  };
}) {
  const target = profileId === "me" ? viewerId : profileId;
  const isSelf = target === viewerId;
  const showOverview = !isSelf || activeSection === "overview";
  const [profile, setProfile] = useState<ProfileData | null>(() => (isSelf && ownProfile?.summary.peek()) || null);
  const [posts, setPosts] = useState<Post[] | null>(() => (isSelf && ownProfile?.posts.peek()) || null);
  const [loadedFor, setLoadedFor] = useState<{ token: string; target: string } | null>(() =>
    isSelf && ownProfile?.summary.peek() ? { token, target } : null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [followBusy, setFollowBusy] = useState(false);
  const [connections, setConnections] = useState<{
    token: string; target: string; direction: ConnectionDirection;
  } | null>(null);
  const [picture, setPicture] = useState<{ token: string; target: string; url: string } | null>(null);
  const hasPicture = loadedFor?.token === token && loadedFor.target === target && profile?.has_picture;

  useEffect(() => {
    let active = true;
    setError("");
    const request = isSelf && ownProfile
      ? Promise.all([ownProfile.summary.load(), showOverview ? ownProfile.posts.load() : Promise.resolve(null)])
      : fetchProfile(token, target).then(async data => {
        const items = showOverview ? (canReadPosts(data, viewerId) ? await fetchProfilePosts(token, target) : []) : null;
        return [data, items] as const;
      });
    request
      .then(([data, items]) => {
        if (!active) return;
        setProfile(data);
        setPosts(items);
        setLoadedFor({ token, target });
      })
      .catch((err) => active && setError(err instanceof Error ? err.message : "The profile could not be loaded."));
    return () => {
      active = false;
    };
  }, [token, viewerId, target, isSelf, ownProfile, attempt, reloadKey, showOverview]);

  useEffect(() => {
    let active = true;
    if (hasPicture) {
      api<{ jpeg: string }>(`/api/profiles/${target}/picture`, token)
        .then(({ jpeg }) => active && setPicture({ token, target, url: `data:image/jpeg;base64,${jpeg}` }))
        .catch(() => {});
    }
    return () => { active = false; };
  }, [hasPicture, target, token, reloadKey, attempt]);

  async function toggleFollow() {
    if (!profile) return;
    setFollowBusy(true);
    setError("");
    try {
      await setFollow(token, profile.id, !profile.viewer_follows && !profile.viewer_requested);
      setAttempt((value) => value + 1);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The follow could not be saved.");
    } finally {
      setFollowBusy(false);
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
  if (!profile || loadedFor?.token !== token || loadedFor.target !== target) return <Skeleton label="Loading profile…" variant="profile" />;
  const canViewPosts = canReadPosts(profile, viewerId);
  const canViewConnections = isSelf || profile.visibility === "public";

  return (
    <div className="profile-page">
      <section className="profile-header" aria-label={`${profile.display_name} profile`}>
        <div className="profile-intro">
          <span className={`avatar ${avatarColor(profile.id)} large-avatar`} aria-hidden="true">
            {hasPicture && picture?.target === target && picture.token === token ? (
              <img src={picture.url} alt="" onError={() => setPicture(null)} />
            ) : initials(profile.display_name)}
          </span>
          <div className="profile-identity">
            <h1>{profile.display_name}</h1>
            <div className="profile-meta">
              <span>@{profile.handle}</span>
              <span className="profile-visibility">{profile.visibility === "private" ? "Private" : "Public"}</span>
            </div>
            {canViewPosts && profile.bio.trim() && <p>{profile.bio}</p>}
          </div>
          {isSelf && onSectionChange && <button className="secondary profile-edit-button"
            onClick={() => onSectionChange("settings", "profile")}>Edit profile</button>}
          {!isSelf && <div className="profile-actions">
            <button
              className={profile.viewer_follows || profile.viewer_requested ? "secondary" : "primary"}
              onClick={toggleFollow}
              disabled={followBusy}
            >
              {followBusy ? "Saving…" : profile.viewer_follows ? "Unfollow" : profile.viewer_requested ? "Cancel request" : profile.visibility === "private" ? "Request to follow" : "Follow"}
            </button>
            {onSafetyChanged && <ProfileSafetyActions key={`${viewerId}:${target}`} token={token} profileId={target}
              name={profile.display_name} onChanged={onSafetyChanged} onBlocked={() => onOpenProfile("me")} />}
          </div>}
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
      </section>
      {isSelf && onSectionChange && <div className="profile-tabs feed-tabs">
        <div className="profile-tab-list" role="group" aria-label="Profile sections">
          <button className={showOverview ? "active" : ""} aria-pressed={showOverview}
            onClick={() => onSectionChange("overview")}>Overview</button>
          <button className={showOverview ? "" : "active"} aria-pressed={!showOverview}
            onClick={() => { if (showOverview) onSectionChange("settings", "profile"); }}>Settings</button>
        </div>
        {requestCount && <button className="profile-requests-shortcut" onClick={() => onSectionChange("settings", "people")}>
          Follow requests {requestCount}
        </button>}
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
      {!showOverview && onSectionChange && <ProfileSettings activePanel={settingsSection}
        onPanelChange={panel => onSectionChange("settings", panel)} requests={requestCount}
        panels={{
          recommendations: settings?.recommendations,
          people: settings?.people,
          data: settings?.data,
          account: settings?.account,
          profile: <ProfileEditor token={token} profile={profile} onSaved={() => {
            setAttempt(value => value + 1);
            onChanged();
          }} />,
        }} />}
      {showOverview && <>
        {isSelf && (favorites || watchSummary) && <div className="profile-overview-panels">{favorites}{watchSummary}</div>}
        <div className="profile-reviews">
        <div className="feed-column">
          {canViewPosts ? <><div className="section-heading">
            <h2>{isSelf ? "Recent" : `${profile.display_name.split(" ")[0]}’s`} ratings &amp; reviews</h2>
          </div>
          {posts ? <PostList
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
          /> : <Skeleton label="Loading reviews…" variant="posts" count={2} />}
          </> : <section className="empty private-profile-notice">
            <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="5" y="10" width="14" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /><path d="M12 14v3" /></svg>
            <h2>This profile is private.</h2>
            <p>{profile.viewer_requested ? "Your follow request is pending approval." : "Request to follow to see their ratings and reviews."}</p>
          </section>}
        </div>
        </div>
      </>}
    </div>
  );
}
