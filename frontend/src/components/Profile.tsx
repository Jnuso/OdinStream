import RouteLink from "./RouteLink";
import Tabs from "./Tabs";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  avatarColor,
  fetchProfile,
  fetchProfilePosts,
  initials,
  setFollow,
  type Review,
  type ProfilePostsPage,
  type Profile as ProfileData,
} from "../data/social";
import ReviewList from "./ReviewList";
import { api } from "../data/api";
import ProfileConnections, { type ConnectionDirection } from "./ProfileConnections";
import { ProfileSafetyActions } from "./ProfileSafety";
import "./Profile.css";
import Skeleton from "./Skeleton";
import ImagePreview from "./ImagePreview";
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
  onEdit: (post: Review) => void;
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
    posts: ReturnType<typeof createPageCache<ProfilePostsPage>>;
  };
}) {
  const target = profileId === "me" ? viewerId : profileId;
  const isSelf = target === viewerId;
  const showOverview = !isSelf || activeSection === "overview";
  const [profile, setProfile] = useState<ProfileData | null>(() => (isSelf && ownProfile?.summary.peek()) || null);
  const [posts, setPosts] = useState<Review[] | null>(() => (isSelf && ownProfile?.posts.peek()?.items) || null);
  const [nextOffset, setNextOffset] = useState<number | null>(() => isSelf ? ownProfile?.posts.peek()?.next_offset ?? null : null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [pageMessage, setPageMessage] = useState("");
  const [moreError, setMoreError] = useState("");
  const generation = useRef(0);
  const morePending = useRef(false);
  const followPending = useRef(false);
  const [loadedFor, setLoadedFor] = useState<{ token: string; target: string; viewerId: string } | null>(() =>
    isSelf && ownProfile?.summary.peek() ? { token, target, viewerId } : null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [followBusy, setFollowBusy] = useState(false);
  const [connections, setConnections] = useState<{
    owner: string; target: string; direction: ConnectionDirection;
  } | null>(null);
  const [picture, setPicture] = useState<{ token: string; target: string; url: string } | null>(null);
  const hasPicture = loadedFor?.token === token && loadedFor.target === target && profile?.has_picture;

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
      ? Promise.all([ownProfile.summary.load(), showOverview ? ownProfile.posts.load() : Promise.resolve(null)])
      : fetchProfile(token, target).then(async data => {
        const items = showOverview ? (canReadPosts(data, viewerId) ? await fetchProfilePosts(token, target) : { items: [], next_offset: null }) : null;
        return [data, items] as const;
      });
    request
      .then(([data, items]) => {
        if (!active) return;
        setProfile(data);
        setPosts(items?.items ?? null);
        setNextOffset(items?.next_offset ?? null);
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
  }, [token, viewerId, target, isSelf, ownProfile, attempt, reloadKey, showOverview]);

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
    if (hasPicture) {
      api<{ jpeg: string }>(`/api/profiles/${target}/picture`, token)
        .then(({ jpeg }) => active && setPicture({ token, target, url: `data:image/jpeg;base64,${jpeg}` }))
        .catch(() => {});
    }
    return () => { active = false; };
  }, [hasPicture, target, token, reloadKey, attempt]);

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
  if (!profile || loadedFor?.viewerId !== viewerId || loadedFor.target !== target) return <Skeleton label="Loading profile…" variant="profile" />;
  const canViewPosts = canReadPosts(profile, viewerId);
  const canViewConnections = isSelf || profile.visibility === "public";
  const pictureUrl = hasPicture && picture?.target === target && picture.token === token ? picture.url : undefined;
  const avatar = <span className={`avatar ${avatarColor(profile.id)} large-avatar`} aria-hidden="true">
    {pictureUrl ? <img src={pictureUrl} alt="" onError={() => setPicture(null)} /> : initials(profile.display_name)}
  </span>;

  return (
    <div className="profile-page">
      {!showOverview && onSectionChange && <div className="page-heading settings-heading">
        <h1>Settings</h1>
        <button className="text-button" onClick={() => onSectionChange("overview")}>View profile →</button>
      </div>}
      <section className="profile-header" aria-label={`${profile.display_name} profile`}>
        <div className="profile-intro">
          {!isSelf && pictureUrl ? <ImagePreview label={`profile photo for ${profile.display_name}`} src={pictureUrl}
            dialogClassName="profile-photo-dialog">{avatar}</ImagePreview> : avatar}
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
            {profile.viewer_follows && profile.follows_viewer && <RouteLink className="secondary"
              to={{ name: "community", tab: "messages", friend: profile.id }}>Message</RouteLink>}
            {onSafetyChanged && <ProfileSafetyActions key={`${viewerId}:${target}`} token={token} profileId={target}
              name={profile.display_name} onChanged={onSafetyChanged} onBlocked={() => onOpenProfile("me")} />}
          </div>}
        </div>
          {canViewPosts && <div className="profile-stats" aria-label="Profile statistics">
            <span>
              <strong>{profile.post_count}</strong> Reviews
            </span>
            {(["followers", "following"] as const).map((direction) => {
              const stat = direction === "followers"
                ? <><strong>{profile.follower_count}</strong> Followers</>
                : <><strong>{profile.following_count}</strong> Following</>;
              return canViewConnections ? (
                <button key={direction} type="button" aria-haspopup="dialog"
                  onClick={() => setConnections({ owner: viewerId, target, direction })}>
                  {stat}
                </button>
              ) : <span key={direction}>{stat}</span>;
            })}
          </div>}
      </section>
      {isSelf && onSectionChange && <div className="profile-tabs feed-tabs">
        <Tabs<ProfileSection> className="profile-tab-list" label="Profile sections"
          active={showOverview ? "overview" : "settings"}
          options={[{ id: "overview", label: "Overview" }, { id: "settings", label: <>Settings {requestCount}</> }]}
          onChange={section => {
            if (section === "overview") onSectionChange(section);
            else if (showOverview) onSectionChange(section, "profile");
          }} />
        {requestCount && <button className="profile-requests-shortcut" onClick={() => onSectionChange("settings", "people")}>
          Follow requests {requestCount}
        </button>}
      </div>}
      {canViewConnections && connections?.target === target && connections.owner === viewerId && (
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
          taste: settings?.taste,
          people: settings?.people,
          data: settings?.data,
          account: settings?.account,
          profile: <ProfileEditor pictureUrl={pictureUrl} token={token} profile={profile} onSaved={() => {
            setAttempt(value => value + 1);
          }} onPersisted={() => {
            ownProfile?.summary.invalidate();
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
          {posts ? <ReviewList
            token={token}
            posts={posts}
            showProfileLink={false}
            viewerId={viewerId}

            onEdit={onEdit}
            onPersisted={() => {
              ownProfile?.posts.invalidate();
              (onPostDeleted ?? onChanged)();
            }}
            onDeleted={() => setAttempt(value => value + 1)}
            empty={
              <section className="empty">
                <h2>No reviews yet.</h2>
                <p>Ratings and reviews will appear here.</p>
              </section>
            }
          /> : <Skeleton label="Loading reviews…" variant="posts" count={2} />}
          {moreError && <p className="form-error" role="alert">{moreError}</p>}
          <span className="sr-only" role="status">{pageMessage}</span>
          {posts && (nextOffset !== null || pageMessage) && <button type="button" className="secondary"
            aria-disabled={loadingMore || refreshing || nextOffset === null} onClick={() => void loadMore()}>
            {loadingMore ? "Loading reviews…" : nextOffset === null ? "All reviews loaded" : moreError ? "Retry loading reviews" : "Load more reviews"}
          </button>}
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
