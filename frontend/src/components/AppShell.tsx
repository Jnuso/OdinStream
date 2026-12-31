import OverflowMenu from "./OverflowMenu";
import { isDemo, resetDemo } from "../data/demoMode";
import RouteLink from "./RouteLink";
import type { Route, SearchFilter } from "../data/routes";
import { useEffect, useRef, type ReactNode } from "react";
import { avatarColor, initials, type Profile } from "../data/social";
import { RequestBadge } from "./FollowRequests";
import NotificationBadge from "./NotificationBadge";
import NavIcon from "./NavIcon";
import BrandWordmark from "./BrandWordmark";
import SearchEntry from "./SearchEntry";

const tabs = [
  { page: "home", label: "Home", icon: "home", to: { name: "home" } },
  { page: "discover", label: "Discover", icon: "search", to: { name: "discover" } },
  { page: "library", label: "Library", icon: "library", to: { name: "library" } },
  { page: "community", label: "Community", icon: "community", to: { name: "community", tab: "following" } },
] as const satisfies readonly { page: Route["name"]; label: string; icon: "home" | "library" | "community" | "search"; to: Route }[];

export default function AppShell({ page, query, category, signedIn, me, requestCount, hasMore, unseenShares, unreadMessages = 0,
  onSearch, onSignOut, children }: {
  page: Route["name"];
  query: string;
  category?: SearchFilter;
  signedIn: boolean;
  me: Profile | null;
  requestCount: number;
  hasMore: boolean;
  unseenShares: number;
  unreadMessages?: number;
  onSearch: (query: string) => void;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const active = page === "stats" ? "library" : page === "title" || page === "cast-crew" || page === "search"
    ? window.history.state?.odinSection ?? "home" : page;
  const closeMenu = () => { if (menu.current) menu.current.open = false; };
  const avatarInitials = me ? initials(me.display_name) : null;
  const pendingLabel = requestCount ? `, ${requestCount > 99 ? "99+" : `${requestCount}${hasMore ? "+" : ""}`} pending follow requests` : "";

  useEffect(() => {
    closeMenu();
  }, [page, query]);

  return <>
    <a className="skip-link" href="#main" onClick={event => {
      event.preventDefault();
      document.getElementById("main")?.focus();
    }}>Skip to content</a>
    <header className={isDemo ? "app-topbar demo-bar" : "app-topbar"}>
      <RouteLink className="app-brand" to={{ name: "home" }}><BrandWordmark /></RouteLink>
      <nav className="app-navigation" aria-label="Main navigation">
        {tabs.filter(tab => !isDemo || tab.page !== "community").map(tab =>
          <RouteLink key={tab.page} to={tab.to} aria-current={active === tab.page ? "page" : undefined}>
          <NavIcon name={tab.icon} /><span>{tab.label}</span>
          {tab.page === "community" && <NotificationBadge count={unseenShares + unreadMessages}
            label={`${unreadMessages} unread ${unreadMessages === 1 ? "message" : "messages"} and ${unseenShares} unseen ${unseenShares === 1 ? "recommendation" : "recommendations"}`} />}
        </RouteLink>)}
      </nav>
      <SearchEntry key={query} query={query} category={category} onSearch={onSearch} />
      {isDemo ? <OverflowMenu className="avatar-menu sample-menu" menuRef={menu}
        label="Demo options" summary={<>Demo <span aria-hidden="true">⌄</span></>}>
        <div className="avatar-menu-panel">
          <p>Explore a sample library. Changes stay in this tab.</p>
          <a href="/tour.html">Watch the tour</a>
          <button type="button" onClick={resetDemo}>Reset sample data</button>
          <a href="/#/home">Exit demo</a>
        </div>
      </OverflowMenu> : signedIn ? <OverflowMenu className="avatar-menu" menuRef={menu}
        label={`${avatarInitials ? `${avatarInitials}, ` : ""}Profile menu${pendingLabel}`}
        summary={<>
          <span aria-hidden="true" className={`avatar ${me ? avatarColor(me.id) : "blue"}`}>{avatarInitials ?? <NavIcon name="profile" />}</span>
          <RequestBadge count={requestCount} hasMore={hasMore} />
        </>}>
        <div className="avatar-menu-panel">
          <RouteLink onClick={closeMenu} to={{ name: "profile", id: "me", section: "overview" }}>Profile</RouteLink>
          <div className="avatar-menu-settings">
            <RouteLink onClick={closeMenu} to={{ name: "profile", id: "me", section: "settings", settingsSection: "profile" }}>Settings</RouteLink>
            {requestCount > 0 && <RouteLink className="avatar-menu-requests"
              aria-label={`Follow requests${pendingLabel}`} onClick={closeMenu}
              to={{ name: "profile", id: "me", section: "settings", settingsSection: "people" }}>
              <RequestBadge count={requestCount} hasMore={hasMore} />
            </RouteLink>}
          </div>
          <button onClick={() => { closeMenu(); onSignOut(); }}>Sign out</button>
        </div>
      </OverflowMenu> : <RouteLink className="secondary app-sign-in" to={{ name: "account" }}>Sign in</RouteLink>}
    </header>
    <main id="main" className="app-main" tabIndex={-1}>
      {children}
      <footer>
        {isDemo ? <span>Demo · Titles, cast, ratings and streaming availability are fictional. Changes stay in this tab.</span>
          : <span>Movie and TV data from <a href="https://www.themoviedb.org/" target="_blank" rel="noreferrer">TMDB</a>.
          Availability provided by <a href="https://www.justwatch.com/" target="_blank" rel="noreferrer">JustWatch</a>.
          This product uses the TMDB API and has no TMDB endorsement or certification.</span>}
      </footer>
    </main>
  </>;
}
