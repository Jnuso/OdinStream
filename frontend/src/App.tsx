import { AppContext } from "./AppContext";
import { isDemo } from "./data/demoMode";
import AppRoutes from "./AppRoutes";
import { lazy, Suspense, use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { supabase } from "./data/auth";
import { navigateRoute, useRoute } from "./data/navigation";
import { useAppSession } from "./data/useAppSession";
import { useAppCaches } from "./data/useAppCaches";
import type { Review, ReviewEpisode, Profile, TitleSummary } from "./data/social";
import { useFollowRequests } from "./data/useFollowRequests";
import { useUnseenShares } from "./data/useUnseenShares";
import { useUnreadMessages } from "./data/messages";
import { screens } from "./data/routeModules";
import Skeleton from "./components/Skeleton";
import AppShell from "./components/AppShell";
import { AccountStatus } from "./components/AccountLayout";
import { ServicesFilterProvider } from "./components/ServicesFilter";
import TrackingProvider from "./components/TrackingProvider";
import "./DesignSystem.css";
import "./Desktop.css";
import "./Personal.css";

const Account = lazy(screens.account);
const Setup = lazy(() => import("./components/Setup"));
const LibraryImport = lazy(() => import("./components/LibraryImport"));
const ReviewComposer = lazy(() => import("./components/ReviewComposer"));

export default function App({ startup }: { startup?: Promise<void> | null }) {
  if (startup) use(startup);
  const auth = useAppSession();
  const { route } = useRoute();
  // Discard drafts, dialogs and viewer caches together when accounts change.
  return <ViewerApp key={auth.viewerId} auth={auth} route={route} />;
}

function ViewerApp({ auth, route }: {
  auth: ReturnType<typeof useAppSession>;
  route: ReturnType<typeof useRoute>["route"];
}) {
  const returnProfile = route.name === "account" ? route.profile : undefined;
  const feed = route.name === "community" && route.tab === "everyone" ? "public" : "following";
  const { session, token, viewerId, setupStatus, recovery } = auth;
  const caches = useAppCaches(token, viewerId, feed);
  const activeViewer = useRef(viewerId);
  useLayoutEffect(() => { activeViewer.current = viewerId; }, [viewerId]);
  const [profileSummary, setProfileSummary] = useState<{ viewerId: string; profile: Profile }>();
  const [composer, setComposer] = useState<{ post: Review } | { title: TitleSummary; episode?: ReviewEpisode } | null>(null);
  const [notice, setNotice] = useState("");
  const [importOwner, setImportOwner] = useState<string | null>(null);
  const [sharesVersion, setSharesVersion] = useState(0);
  const [messagesVersion, setMessagesVersion] = useState(0);
  const signedIn = !!token && setupStatus === "ready";
  const shareToken = signedIn && !recovery && !isDemo ? token : null;
  const unseenShares = useUnseenShares(shareToken, viewerId, sharesVersion);
  const unreadMessages = useUnreadMessages(shareToken, viewerId, messagesVersion);
  const requests = useFollowRequests(shareToken, viewerId, !!shareToken, caches.socialVersion, caches.refreshSocial);
  const me = profileSummary?.viewerId === viewerId ? profileSummary.profile : null;

  useEffect(() => {
    if (!signedIn || isDemo) return;
    let active = true;
    caches.profile.summary.load()
      .then(profile => { if (active) setProfileSummary({ profile, viewerId }); })
      .catch(() => {});
    return () => { active = false; };
  }, [signedIn, viewerId, caches.profile.summary]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!isDemo && route.name === "account" && signedIn && !recovery && !auth.authError) {
      navigateRoute(returnProfile ? { name: "profile", id: returnProfile, section: "overview" }
        : { name: "profile", id: "me", section: "settings", settingsSection: "account" }, true);
    }
  }, [route.name, returnProfile, signedIn, recovery, auth.authError]);

  async function signOut(scope: "global" | "local" = "global") {
    const result = await supabase?.auth.signOut({ scope });
    if (result?.error) setNotice(result.error.message);
    else navigateRoute({ name: "home" });
  }

  if (!auth.authReady) return <AccountStatus />;
  if (token && !recovery) {
    if (setupStatus === "checking") return <AccountStatus key="setup" waking />;
    if (setupStatus === "error") return <AccountStatus error onRetry={auth.retrySetup} onSignOut={() => void signOut("local")} />;
    if (setupStatus === "needed") return <Suspense fallback={<AccountStatus />}><Setup key={viewerId} token={token} onComplete={() => {
      auth.finishSetup();
      if (!returnProfile && route.name !== "title") navigateRoute({ name: "home" });
    }} onSignOut={() => void signOut("local")} /></Suspense>;
  }

  const account = (embedded = false) => <Account key={`account-${viewerId || "guest"}`} session={session} recovery={recovery} callbackError={auth.authError}
    embedded={embedded} onClearCallbackError={auth.dismissAuthError}
    onRecoveryComplete={() => { auth.finishRecovery(); setNotice("Password updated."); }}
    onSignedIn={() => { if (!returnProfile) navigateRoute({ name: "home" }); }} onDeleted={() => {
      void supabase?.auth.signOut({ scope: "local" });
      auth.clearSession();
      navigateRoute({ name: "home" });
    }} />;

  if (recovery && token) return <Suspense fallback={<AccountStatus />}>{account()}</Suspense>;

  return <>
      <ServicesFilterProvider key={viewerId} viewerId={viewerId} preferences={caches.preferences}>
        <AppContext value={{ token, viewerId, signedIn, caches, unseenShares, unreadMessages, requests, shareToken, account,
          refreshShares: () => {
            if (activeViewer.current === viewerId) setSharesVersion(version => version + 1);
          },
          refreshMessages: () => {
            if (activeViewer.current === viewerId) setMessagesVersion(version => version + 1);
          },
          openLibraryImport: () => setImportOwner(viewerId),
          editReview: post => setComposer({ post }), writeReview: (title, episode) => setComposer({ title, episode }) }}>
          <TrackingProvider key={viewerId} hydrate={route.name === "library" || route.name === "stats"}
            active={signedIn && ["home", "discover", "library", "stats", "title", "search", "cast-crew"].includes(route.name)}>
            <AppShell page={route.name} query={route.name === "search" ? route.query : ""} signedIn={signedIn} me={me}
              category={route.name === "search" ? route.filter : undefined}
              requestCount={requests.items.length} hasMore={requests.hasMore} unseenShares={unseenShares.count} unreadMessages={unreadMessages}
              onSearch={query => navigateRoute({ name: "search", query })} onSignOut={() => void signOut()}>
              <Suspense fallback={<Skeleton variant="rows" label="Loading page…" />}>
                <AppRoutes route={route} />
              </Suspense>
            </AppShell>
          </TrackingProvider>
        </AppContext>
      </ServicesFilterProvider>
    <Suspense fallback={<div className="tracking-toast" role="status">Opening…</div>}>
      {signedIn && !recovery && token && importOwner === viewerId && <LibraryImport key={`import-${viewerId}`} token={token}
        onClose={() => setImportOwner(null)} onSaved={caches.refreshLibrary}
        onLibrary={() => { setImportOwner(null); navigateRoute({ name: "library" }); }} />}
      {composer && token && <ReviewComposer token={token}
        post={"post" in composer ? composer.post : undefined} initialTitle={"title" in composer ? composer.title : undefined}
        initialEpisode={"title" in composer ? composer.episode : undefined}
        onClose={() => setComposer(null)} onSaved={message => {
          setComposer(null);
          setNotice(message);
          caches.refreshReviews();
        }} />}
    </Suspense>
    <div className={`toast ${notice ? "visible" : ""}`} role="status">{notice}</div>
  </>;
}
