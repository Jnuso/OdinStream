import { useLayoutEffect, useRef } from "react";
import { api } from "./data/api";
import type { Review } from "./data/social";
import { useAppContext } from "./AppContext";
import { goBack, navigateRoute, type ProfileSection, type ProfileSettingsSection } from "./data/navigation";
import type { Route } from "./data/routes";
import { AccountFavorites, AccountPreferences } from "./components/Account";
import Home from "./components/Home";
import CatalogSearch from "./components/CatalogSearch";
import CastCrewPage from "./pages/CastCrewPage";
import Activity from "./components/Activity";
import FindPeople from "./components/FindPeople";
import Library from "./components/Library";
import ViewingStats from "./components/ViewingStats";
import ProfileScreen from "./components/Profile";
import { ProfileFavorites, ProfileWatchSummary } from "./components/ProfileOverview";
import ProfileSafetySettings from "./components/ProfileSafety";
import TitlePage from "./pages/TitlePage";
import RouteLink from "./components/RouteLink";
import FollowRequests, { RequestBadge } from "./components/FollowRequests";
import ShareInbox, { InboxTeaser } from "./components/ShareInbox";
import Messages from "./components/Messages";

function openProfile(id: string, section: ProfileSection = "overview", settingsSection?: ProfileSettingsSection) {
  navigateRoute({ name: "profile", id, section, settingsSection });
}

export default function AppRoutes({ route }: { route: Route }) {
  const { token, viewerId, signedIn, caches, unseenShares, requests, shareToken, openLibraryImport,
    editReview, writeReview, refreshShares, refreshMessages, account } = useAppContext();
  const activeScreen = useRef({ viewerId, route: route.name });
  useLayoutEffect(() => { activeScreen.current = { viewerId, route: route.name }; }, [viewerId, route.name]);
  const setPage = (name: "home" | "library" | "stats" | "account") => navigateRoute({ name });
  const signIn = () => setPage("account");
  const openInbox = () => navigateRoute({ name: "activity", tab: "inbox" });
  const refreshSafety = () => { caches.refreshSocial(); refreshShares(); };
  const shareActions = shareToken ? { token: shareToken, onSaved: caches.refreshLibrary, onSharesChanged: refreshShares } : null;

  switch (route.name) {
    case "home":
      return <Home key={viewerId || "guest"} token={token} library={caches.library} libraryVersion={caches.libraryVersion}
        progressVersion={caches.progressVersion}
        recommendations={caches.recommendations}
        onOpenLibrary={() => setPage("library")}
        sentToYou={shareActions && <InboxTeaser {...shareActions} items={unseenShares.items} />}
        onSignIn={signIn} onProgressChange={() => { caches.refreshProgress(); caches.refreshLibrary(); }} />;
    case "library":
      return <Library key={viewerId || "guest"} token={token} cache={caches.library} version={caches.libraryVersion}
        progressVersion={caches.progressVersion}
        routeFilter={route.status} routeMedia={route.media} routeHidden={route.hidden}
        onFilter={(status, media, hidden) => navigateRoute({ name: "library", status, media, hidden })}
        onActivityChange={() => { caches.refreshProgress(); caches.refreshLibrary(); }} onReview={async title => {
          if (!token) return;
          const reviews = await api<{ items: Review[] }>(`/api/titles/${title.media_type}/${title.id}/posts`, token);
          if (activeScreen.current.viewerId !== viewerId || activeScreen.current.route !== "library") return;
          const own = reviews.items.find(review => review.author.id === viewerId);
          if (own) editReview(own);
          else writeReview(title);
        }} onSignIn={signIn} onBrowse={() => setPage("home")}
        onImport={signedIn ? openLibraryImport : undefined} />;
    case "stats":
      return token ? <ViewingStats key={`${viewerId}:${caches.statsVersion}`} token={token} cache={caches.stats} onLibrary={() => setPage("library")} />
        : <section><div className="page-heading"><h1>Viewing stats</h1></div>
          <SignInPrompt text="Sign in to see your viewing stats." onSignIn={signIn} /></section>;
    case "search":
      return <CatalogSearch token={token} externalQuery={route.query} externalPage={route.page} externalFilter={route.filter}
        onViewChange={(page, filter) => navigateRoute({ ...route, page, filter: filter ?? undefined })} onClearQuery={() => {
        navigateRoute({ name: "search", query: "" });
        document.getElementById("catalog-query")?.focus();
      }} />;
    case "account":
      return account();
    case "activity": {
      const feed = route.tab === "everyone" ? "public" : "following";
      return <section className="activity-page">
        <div className="page-heading"><h1>Activity</h1></div>
        {token ? <Activity token={token} cache={caches.activity} viewerId={viewerId} scope={feed}
          onScope={scope => navigateRoute({ name: "activity", tab: scope === "public" ? "everyone" : "following" })}
          onEdit={editReview} onPostDeleted={caches.refreshReviews} onUpvotePersisted={caches.refreshSocial}
          reloadKey={caches.socialVersion}
          inbox={shareActions ? { active: route.tab === "inbox", count: unseenShares.count, onOpen: openInbox, content: <ShareInbox key={viewerId} {...shareActions} /> } : undefined}
          people={<FindPeople key={viewerId} token={token} onOpenProfile={openProfile} onChange={caches.refreshSocial} />} />
          : <SignInPrompt text="Sign in to see reviews from people you follow." onSignIn={signIn} />}
      </section>;
    }
    case "messages":
      return shareToken ? <Messages key={viewerId} token={shareToken} viewerId={viewerId} friendId={route.friend}
        attach={route.attach} onRead={refreshMessages} />
        : <section><div className="page-heading"><h1>Messages</h1></div>
          <SignInPrompt text="Sign in to message friends who follow you back." onSignIn={signIn} /></section>;
    case "profile":
      return token ? <ProfileScreen key={`${viewerId}:${route.id}`} ownProfile={caches.profile} token={token} viewerId={viewerId} profileId={route.id}
        reloadKey={caches.socialVersion} onOpenProfile={openProfile} onEdit={editReview}
        onChanged={caches.refreshSocial} onPostDeleted={caches.refreshReviews}
        onSafetyChanged={refreshSafety}
        activeSection={route.section} settingsSection={route.settingsSection}
        onSectionChange={(section, panel) => openProfile("me", section, panel)}
        requestCount={requests.items.length > 0 && <RequestBadge count={requests.items.length} hasMore={requests.hasMore} />}
        favorites={<ProfileFavorites token={token} version={caches.favoriteVersion} />}
        watchSummary={<ProfileWatchSummary cache={caches.stats} onOpenStats={() => setPage("stats")} />}
        settings={{
          taste: <>
            <AccountPreferences key={viewerId} token={token} cache={caches.preferences} onPersisted={caches.refreshPicks} />
            <AccountFavorites key={`favorites-${viewerId}`} token={token} onPersisted={caches.refreshFavorites} />
          </>,
          people: <>
            <FollowRequests model={requests} onOpenProfile={openProfile} showEmpty />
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
          <SignInPrompt text={route.id === "me" ? "Sign in to see your reviews and manage your settings." : "Sign in to view this profile."}
            onSignIn={route.id === "me" ? signIn : () => navigateRoute({ name: "account", profile: route.id })} />
        </section>;
    case "title":
      return <TitlePage key={`${viewerId}:${route.mediaType}:${route.id}`}
        selection={{ media_type: route.mediaType, id: route.id }} progressAnchor={route.section === "progress"} sharedProfile={route.sharedProfile}
        token={token} viewerId={viewerId} reloadKey={caches.socialVersion} onClose={goBack}
        onReview={writeReview} onEdit={editReview}
        onSaved={caches.refreshLibrary} onProgressChange={() => { caches.refreshProgress(); caches.refreshLibrary(); }} />;
    case "cast-crew":
      return <CastCrewPage key={`${viewerId}:${route.id}:${route.role}`} id={route.id} role={route.role}
        token={token} onFavoriteChange={caches.refreshFavorites} />;
    case "title-not-found":
      return <section className="empty"><h1>Title not found</h1><RouteLink to={{ name: "home" }}>Home</RouteLink></section>;
  }
}

function SignInPrompt({ text, onSignIn }: { text: string; onSignIn: () => void }) {
  return <section className="empty"><p>{text}</p><button className="primary" onClick={onSignIn}>Sign in</button></section>;
}
