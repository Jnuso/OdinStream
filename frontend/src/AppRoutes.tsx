import { lazy } from "react";
import { isDemo } from "./data/demoMode";
import { screens } from "./data/routeModules";
import { useAppContext } from "./AppContext";
import { goBack, navigateRoute, type ProfileSection, type ProfileSettingsSection } from "./data/navigation";
import type { Route } from "./data/routes";
import HomePage from "./pages/HomePage";
import DiscoverPage from "./pages/DiscoverPage";
import SearchPage from "./pages/SearchPage";
import RouteLink from "./components/RouteLink";
import FollowRequests, { RequestBadge } from "./components/FollowRequests";
import ShareInbox, { InboxTeaser } from "./components/ShareInbox";
import NotificationBadge from "./components/NotificationBadge";
import Tabs from "./components/Tabs";

const LibraryPage = lazy(screens.library);
const TitlePage = lazy(screens.title);
const CastCrewPage = lazy(screens["cast-crew"]);
const Activity = lazy(screens.community);
const Messages = lazy(screens.messages);
const ProfileScreen = lazy(screens.profile);
const StatisticsPage = lazy(screens.stats);
const CatalogSearch = lazy(screens.members);
const FindPeople = lazy(() => import("./components/FindPeople"));
const ProfileSafetySettings = lazy(() => import("./components/ProfileSafety"));
const AccountFavorites = lazy(() => screens.account().then(module => ({ default: module.AccountFavorites })));
const AccountPreferences = lazy(() => screens.account().then(module => ({ default: module.AccountPreferences })));
const ProfileFavorites = lazy(() => import("./components/ProfileOverview").then(module => ({ default: module.ProfileFavorites })));
const ProfileWatchSummary = lazy(() => import("./components/ProfileOverview").then(module => ({ default: module.ProfileWatchSummary })));

function openProfile(id: string, section: ProfileSection = "overview", settingsSection?: ProfileSettingsSection) {
  navigateRoute({ name: "profile", id, section, settingsSection });
}

export default function AppRoutes({ route }: { route: Route }) {
  const { token, viewerId, shareToken, caches, unseenShares, unreadMessages, requests, openLibraryImport,
    editReview, writeReview, refreshShares, refreshMessages, account } = useAppContext();
  const setPage = (name: "home" | "library" | "stats" | "account") => navigateRoute({ name });
  const signIn = () => setPage("account");
  const refreshSafety = () => { caches.refreshSocial(); refreshShares(); };
  const shareActions = shareToken ? { token: shareToken, onSaved: caches.refreshLibrary, onSharesChanged: refreshShares } : null;

  if (isDemo && (["account", "profile", "community"].includes(route.name) ||
      route.name === "search" && route.filter === "user")) {
    return <section className="personal-page">
      <h1>Sample library</h1>
      <p>Sign in to your own account to use these features.</p>
      <div className="controls-line">
        <button className="primary" onClick={() => setPage("home")}>Back to demo</button>
        <a className="link-action" href="/#/account">Exit and sign in</a>
      </div>
    </section>;
  }
  switch (route.name) {
    case "home":
      return <><HomePage />{shareActions && <InboxTeaser {...shareActions} items={unseenShares.items} />}</>;
    case "discover":
      return <DiscoverPage route={route} />;
    case "library":
      return token ? <LibraryPage route={route} /> : <section className="personal-page">
        <h1>My Library</h1><SignInPrompt text="Sign in to see your watchlist, history and ratings." onSignIn={signIn} />
      </section>;
    case "stats":
      return token ? <StatisticsPage /> : <section className="personal-page">
        <h1>Statistics</h1><SignInPrompt text="Sign in to see your viewing statistics." onSignIn={signIn} />
      </section>;
    case "search":
      return route.filter === "user"
        ? <CatalogSearch token={token} externalQuery={route.query} externalPage={route.page} externalFilter="user"
          onViewChange={(page, filter) => navigateRoute({ ...route, page, filter: filter ?? undefined })}
          onClearQuery={() => navigateRoute({ name: "search", query: "" })} />
        : <SearchPage key={JSON.stringify(route)} route={route} />;
    case "account":
      return account();
    case "community": {
      const view = route.tab === "everyone" ? "following" : route.tab;
      let content;
      if (route.tab === "messages") {
        content = shareToken ? <Messages key={viewerId} token={shareToken} viewerId={viewerId} friendId={route.friend}
          attach={route.attach} onRead={refreshMessages}
          earlierRecommendations={shareActions && <ShareInbox {...shareActions} embedded />} />
          : <SignInPrompt text="Sign in to message friends who follow you back." onSignIn={signIn} />;
      } else {
        content = token ? <Activity token={token} cache={caches.activity} viewerId={viewerId}
          scope={route.tab === "everyone" ? "public" : "following"}
          onScope={scope => navigateRoute({ name: "community", tab: scope === "public" ? "everyone" : "following" })}
          onEdit={editReview} onPostDeleted={caches.refreshReviews} onUpvotePersisted={caches.refreshSocial}
          reloadKey={caches.socialVersion}
          people={<FindPeople key={viewerId} token={token} onOpenProfile={openProfile} onChange={caches.refreshSocial} />} />
          : <SignInPrompt text="Sign in to see reviews from people you follow." onSignIn={signIn} />;
      }
      return <section className="community-page">
        <div className="page-heading"><h1>Community</h1></div>
        <Tabs<"following" | "messages"> className="feed-tabs community-tabs" label="Community views"
          active={view} onChange={tab => {
            if (tab !== view) navigateRoute({ name: "community", tab });
          }}
          options={[
            { id: "following", label: "Feed" },
            { id: "messages", label: <>Messages <NotificationBadge count={unreadMessages + unseenShares.count}
              label={`${unreadMessages} unread ${unreadMessages === 1 ? "message" : "messages"} and ${unseenShares.count} unseen ${unseenShares.count === 1 ? "recommendation" : "recommendations"}`} /></> },
          ]} />
        {content}
      </section>;
    }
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
