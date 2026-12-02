import { useEffect, useState } from "react";
import { supabase } from "./data/auth";
import { useNavigation, type Page, type ProfileSection, type ProfileSettingsSection } from "./data/navigation";
import { useAppSession } from "./data/useAppSession";
import { useAppCaches } from "./data/useAppCaches";
import type { MediaType, Post, Profile, TitleSummary } from "./data/social";
import { useFollowRequests } from "./data/useFollowRequests";
import { useUnseenShares } from "./data/useUnseenShares";
import AppShell from "./components/AppShell";
import Account, { AccountFavorites, AccountPreferences } from "./components/Account";
import Setup from "./components/Setup";
import { AccountStatus } from "./components/AccountLayout";
import Home from "./components/Home";
import CatalogSearch from "./components/CatalogSearch";
import ActorCredits, { type Actor, type CreditRole } from "./components/ActorCredits";
import Feed from "./components/Feed";
import FindPeople from "./components/FindPeople";
import Library from "./components/Library";
import LibraryImport from "./components/LibraryImport";
import ViewingStats from "./components/ViewingStats";
import PostComposer from "./components/PostComposer";
import ProfileScreen from "./components/Profile";
import { ProfileFavorites, ProfileWatchSummary } from "./components/ProfileOverview";
import ProfileSafetySettings from "./components/ProfileSafety";
import TitleDetails from "./components/TitleDetails";
import FollowRequests, { RequestBadge } from "./components/FollowRequests";
import ShareInbox, { SentToYou } from "./components/ShareInbox";
import "./DesignSystem.css";

export default function App() {
  const { page, feed, profileId, profileSection, profileSettingsSection, searchQuery, inbox, linkedTitle, navigate } = useNavigation();
  const auth = useAppSession();
  const { session, token, viewerId, setupStatus, recovery } = auth;
  const caches = useAppCaches(token, viewerId, feed);
  const [profileSummary, setProfileSummary] = useState<{ viewerId: string; profile: Profile }>();
  const [streamingChoice, setStreamingChoice] = useState<{ viewerId: string; enabled: boolean }>();
  const [selection, setSelection] = useState<{ media_type: MediaType; id: number } | null>(null);
  const [person, setPerson] = useState<{ actor: Actor; role: CreditRole } | null>(null);
  const [composer, setComposer] = useState<{ post: Post } | { title: TitleSummary } | null>(null);
  const [notice, setNotice] = useState("");
  const [importOwner, setImportOwner] = useState<string | null>(null);
  const [sharesVersion, setSharesVersion] = useState(0);
  const signedIn = !!token && setupStatus === "ready";
  const shareToken = signedIn && !recovery ? token : null;
  const unseenShares = useUnseenShares(shareToken, viewerId, sharesVersion);
  const requests = useFollowRequests(token, viewerId, signedIn && !recovery, caches.socialVersion, caches.refreshSocial);
  const me = profileSummary?.viewerId === viewerId ? profileSummary.profile : null;
  const selectedTitle = linkedTitle ?? selection;

  useEffect(() => {
    if (!signedIn) return;
    let active = true;
    caches.profile.summary.load()
      .then(profile => { if (active) setProfileSummary({ profile, viewerId }); })
      .catch(() => {});
    return () => { active = false; };
  }, [signedIn, viewerId, caches.profile.summary]);

  useEffect(() => {
    setSelection(null);
    setPerson(null);
  }, [page, profileId, profileSection, profileSettingsSection, searchQuery, linkedTitle?.media_type, linkedTitle?.id]);

  useEffect(() => { document.documentElement.scrollTop = 0; }, [page, profileId]);

  useEffect(() => {
    setComposer(null);
    setSelection(null);
    setPerson(null);
    setImportOwner(null);
  }, [viewerId]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (page === "account" && signedIn && !recovery && !auth.authError) {
      navigate({ page: "profile", feed, profileId: "me", profileSection: "settings", profileSettingsSection: "account" });
    }
  }, [page, signedIn, recovery, auth.authError, feed, navigate]);

  function openProfile(id: string, section: ProfileSection = "overview", panel?: ProfileSettingsSection) {
    navigate({ page: "profile", feed, profileId: id, profileSection: section, profileSettingsSection: panel });
  }

  function setPage(next: Page) {
    if (next === "profile" && signedIn) openProfile("me");
    else navigate({ page: next, feed, profileId: "me" });
  }

  function submitSearch(query: string) {
    navigate({ page: "search", feed, profileId: "me", searchQuery: query });
  }

  function openTitle(mediaType: MediaType, id: number) {
    const title = { media_type: mediaType, id };
    if (linkedTitle) navigate({ page: "home", feed: "following", profileId: "me", linkedTitle: title });
    else setSelection(title);
  }

  function closeTitle() {
    setSelection(null);
    if (linkedTitle) navigate({ page: "home", feed: "following", profileId: "me" }, true);
  }

  function editReview(post: Post) {
    setComposer({ post });
  }

  async function signOut(scope: "global" | "local" = "global") {
    const result = await supabase?.auth.signOut({ scope });
    if (result?.error) setNotice(result.error.message);
    else setPage("home");
  }

  const signIn = () => setPage("account");
  const openTastes = () => openProfile("me", "settings", "recommendations");
  const openSettings = () => openProfile("me", "settings", "profile");
  const openFollowRequests = () => openProfile("me", "settings", "people");
  const openLibraryImport = () => setImportOwner(viewerId);
  const openInbox = () => navigate({ page: "feed", feed, profileId: "me", inbox: true });
  const refreshSafety = () => {
    caches.refreshSocial();
    setSharesVersion(version => version + 1);
  };
  const shareActions = shareToken ? {
    token: shareToken, onOpenTitle: openTitle, onSaved: caches.refreshLibrary,
    onSharesChanged: () => setSharesVersion(version => version + 1),
  } : null;

  if (!auth.authReady) return <AccountStatus />;
  if (token && !recovery) {
    if (setupStatus === "checking") return <AccountStatus key="setup" waking />;
    if (setupStatus === "error") return <AccountStatus error onRetry={auth.retrySetup} onSignOut={() => void signOut("local")} />;
    if (setupStatus === "needed") return <Setup key={viewerId} token={token} onComplete={() => {
      auth.finishSetup();
      setPage("home");
    }} onSignOut={() => void signOut("local")} />;
  }

  const account = (embedded = false) => <Account key={`account-${viewerId || "guest"}`} session={session} recovery={recovery} callbackError={auth.authError}
    embedded={embedded} onClearCallbackError={auth.dismissAuthError} onRecoveryComplete={auth.finishRecovery}
    onSignedIn={() => setPage("home")} onDeleted={() => {
      void supabase?.auth.signOut({ scope: "local" });
      auth.clearSession();
      setPage("home");
    }} />;

  let content;
  switch (page) {
    case "home":
      content = <Home key={viewerId || "guest"} token={token} library={caches.library} libraryVersion={caches.libraryVersion}
        progressVersion={caches.progressVersion}
        recommendations={caches.recommendations} preferences={caches.preferences}
        streamingOverride={streamingChoice?.viewerId === viewerId ? streamingChoice.enabled : undefined}
        onStreamingChange={enabled => setStreamingChoice({ viewerId, enabled })}
        onOpenTitle={openTitle} onOpenLibrary={() => setPage("library")} onOpenTastes={openTastes}
        sentToYou={shareActions && <SentToYou {...shareActions} items={unseenShares.items} onInbox={openInbox} />}
        onSignIn={signIn} onProgressChange={caches.refreshPicks} />;
      break;
    case "library":
      content = <Library key={viewerId || "guest"} token={token} cache={caches.library} version={caches.libraryVersion}
        progressVersion={caches.progressVersion}
        onOpenTitle={openTitle} onActivityChange={caches.refreshPicks} onSignIn={signIn} onBrowse={() => setPage("home")}
        onImport={signedIn ? openLibraryImport : undefined} onStats={() => setPage("stats")} />;
      break;
    case "stats":
      content = token ? <ViewingStats key={viewerId} token={token} cache={caches.stats} onLibrary={() => setPage("library")} />
        : <section><div className="page-heading"><h1>Viewing stats</h1></div>
          <SignInPrompt text="Sign in to see your viewing stats." onSignIn={signIn} /></section>;
      break;
    case "search":
      content = <CatalogSearch token={token} externalQuery={searchQuery ?? ""} onClearQuery={() => {
        submitSearch("");
        document.getElementById("catalog-query")?.focus();
      }} onOpenTitle={openTitle} onOpenPerson={(actor, role) => setPerson({ actor, role })} />;
      break;
    case "account":
      content = account();
      break;
    case "feed":
      content = <section className="activity-page">
        <div className="page-heading"><h1>Activity</h1></div>
        {token ? <Feed token={token} cache={caches.activity} viewerId={viewerId} scope={feed}
          onScope={scope => navigate({ page: "feed", feed: scope, profileId: "me" })}
          onOpenProfile={openProfile} onOpenTitle={openTitle} onEdit={editReview} onPostDeleted={caches.refreshReviews}
          reloadKey={caches.socialVersion}
          inbox={shareActions ? { active: Boolean(inbox), onOpen: openInbox, content: <ShareInbox key={viewerId} {...shareActions} /> } : undefined}
          people={<FindPeople key={viewerId} token={token} onOpenProfile={openProfile} onChange={caches.refreshSocial} />} />
          : <SignInPrompt text="Sign in to see ratings and reviews from people you follow." onSignIn={signIn} />}
      </section>;
      break;
    case "profile":
      content = token ? <ProfileScreen key={`${viewerId}:${profileId}`} ownProfile={caches.profile} token={token} viewerId={viewerId} profileId={profileId}
        reloadKey={caches.socialVersion} onOpenProfile={openProfile} onOpenTitle={openTitle} onEdit={editReview}
        onChanged={caches.refreshSocial} onPostDeleted={caches.refreshReviews}
        onSafetyChanged={refreshSafety}
        activeSection={profileSection} settingsSection={profileSettingsSection}
        onSectionChange={(section, panel) => openProfile("me", section, panel)}
        requestCount={requests.items.length > 0 && <RequestBadge count={requests.items.length} hasMore={requests.hasMore} />}
        favorites={<ProfileFavorites token={token} version={caches.favoriteVersion}
          onManage={openTastes} onOpenTitle={openTitle} onChanged={caches.refreshFavorites} />}
        watchSummary={<ProfileWatchSummary cache={caches.stats} onOpenStats={() => setPage("stats")} />}
        settings={{
          recommendations: <>
            <AccountPreferences key={viewerId} token={token} cache={caches.preferences} onPersisted={caches.refreshPicks} />
            <AccountFavorites key={`favorites-${viewerId}`} token={token} onChange={caches.refreshFavorites} />
          </>,
          people: <>
            <FollowRequests key={`requests-${viewerId}`} model={requests} onOpenProfile={openProfile} showEmpty />
            <ProfileSafetySettings key={viewerId} token={token} onChanged={refreshSafety} />
          </>,
          data: <section className="account-preferences library-import-settings">
            <h2>Import your library</h2>
            <p className="muted">Bring over your movies from Letterboxd or your movie and TV history from Trakt.</p>
            <button className="secondary" onClick={openLibraryImport}>Import library</button>
          </section>,
          account: account(true),
        }} /> : <section>
          <div className="page-heading"><h1>Profile</h1></div>
          <SignInPrompt text="Sign in to see your reviews and manage your tastes and settings." onSignIn={signIn} />
        </section>;
      break;
  }

  return <>
    <AppShell page={page} query={searchQuery ?? ""} signedIn={signedIn} me={me}
      requestCount={requests.items.length} hasMore={requests.hasMore} unseenShares={unseenShares.count}
      onNavigate={setPage} onSearch={submitSearch} onProfile={() => openProfile("me")}
      onSettings={openSettings} onFollowRequests={openFollowRequests} onSignOut={() => void signOut()}>
      {content}
    </AppShell>
    {signedIn && !recovery && token && importOwner === viewerId && <LibraryImport key={viewerId} token={token}
      onClose={() => setImportOwner(null)} onSaved={caches.refreshLibrary}
      onLibrary={() => { setImportOwner(null); setPage("library"); }} />}
    {page === "search" && person && <ActorCredits key={person.actor.id} actor={person.actor} role={person.role} token={token}
      onClose={() => setPerson(null)} onOpenTitle={openTitle} onFavoriteChange={caches.refreshFavorites} />}
    {selectedTitle && <TitleDetails key={`${viewerId}:${selectedTitle.media_type}:${selectedTitle.id}`} selection={selectedTitle} token={token}
      viewerId={viewerId} reloadKey={caches.socialVersion} onClose={closeTitle}
      onReview={title => setComposer({ title })} onOpenProfile={openProfile} onEdit={editReview}
      onOpenTitle={openTitle} onSaved={caches.refreshLibrary} onProgressChange={caches.refreshProgress}
      onFavoriteChange={caches.refreshFavorites} />}
    {composer && token && <PostComposer token={token}
      post={"post" in composer ? composer.post : undefined} initialTitle={"title" in composer ? composer.title : undefined}
      onClose={() => setComposer(null)} onSaved={message => {
        setComposer(null);
        setNotice(message);
        caches.refreshReviews();
      }} />}
    <div className={`toast ${notice ? "visible" : ""}`} role="status">{notice}</div>
  </>;
}

function SignInPrompt({ text, onSignIn }: { text: string; onSignIn: () => void }) {
  return <section className="empty"><p>{text}</p><button className="primary" onClick={onSignIn}>Sign in</button></section>;
}
