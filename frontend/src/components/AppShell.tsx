import OverflowMenu from "./OverflowMenu";
import RouteLink from "./RouteLink";
import type { Route } from "../data/routes";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { avatarColor, initials, type Profile } from "../data/social";
import { RequestBadge } from "./FollowRequests";
import { UnseenShareBadge } from "./ShareInbox";
import NavIcon from "./NavIcon";
import BrandWordmark from "./BrandWordmark";

const tabs = [
  { page: "home", label: "Home", icon: "home", to: { name: "home" } },
  { page: "library", label: "Library", icon: "library", to: { name: "library" } },
  { page: "activity", label: "Activity", icon: "feed", to: { name: "activity", tab: "following" } },
  { page: "messages", label: "Messages", icon: "messages", to: { name: "messages" } },
  { page: "profile", label: "Profile", icon: "profile", to: { name: "profile", id: "me", section: "overview" } },
] as const satisfies readonly { page: Route["name"]; label: string; icon: "home" | "library" | "feed" | "messages" | "profile"; to: Route }[];

export default function AppShell({ page, query, signedIn, me, requestCount, hasMore, unseenShares, unreadMessages = 0,
  onSearch, onSignOut, children }: {
  page: Route["name"];
  query: string;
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
  const [draft, setDraft] = useState(query);
  const menu = useRef<HTMLDetailsElement>(null);
  const closeMenu = () => { if (menu.current) menu.current.open = false; };
  const avatarInitials = me ? initials(me.display_name) : null;
  const pendingLabel = requestCount ? `, ${requestCount > 99 ? "99+" : `${requestCount}${hasMore ? "+" : ""}`} pending follow requests` : "";

  useEffect(() => {
    if (page === "search") setDraft(query);
    closeMenu();
  }, [page, query]);

  return <>
    <a className="skip-link" href="#main" onClick={event => {
      event.preventDefault();
      document.getElementById("main")?.focus();
    }}>Skip to content</a>
    <header className="app-topbar">
      <RouteLink className="app-brand" to={{ name: "home" }}><BrandWordmark /></RouteLink>
      <form className="app-search" role="search" onSubmit={event => {
        event.preventDefault();
        if (draft.trim()) onSearch(draft.trim());
      }}>
        <input id="catalog-query" type="search" aria-label="Search catalog"
          placeholder="Search titles, cast & crew" maxLength={200}
          value={draft} onChange={event => setDraft(event.target.value)} />
        <button aria-label="Search" type="submit"><NavIcon name="search" /></button>
      </form>
      {signedIn ? <OverflowMenu className="avatar-menu" menuRef={menu}
        label={`${avatarInitials ? `${avatarInitials}, ` : ""}Profile menu${pendingLabel}`}
        summary={<>
          <span aria-hidden="true" className={`avatar ${me ? avatarColor(me.id) : "blue"}`}>{avatarInitials ?? <NavIcon name="profile" />}</span>
          <RequestBadge count={requestCount} hasMore={hasMore} />
        </>}>
        <div className="avatar-menu-panel">
          <RouteLink onClick={closeMenu} to={{ name: "profile", id: "me", section: "overview" }}>Profile</RouteLink>
          <div className="avatar-menu-settings">
            <RouteLink onClick={closeMenu} to={{ name: "profile", id: "me", section: "settings" }}>Settings</RouteLink>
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
    <nav className="app-navigation" aria-label="Main navigation">
      {tabs.map(tab => <RouteLink key={tab.page} to={tab.to} aria-current={page === tab.page || page === "stats" && tab.page === "library" ? "page" : undefined}>
        <NavIcon name={tab.icon} /><span>{tab.label}</span>
        {tab.page === "activity" && <UnseenShareBadge count={unseenShares} />}
        {tab.page === "messages" && unreadMessages > 0 && <span className="unseen-share-badge" role="img"
          aria-label={`${unreadMessages} unread ${unreadMessages === 1 ? "message" : "messages"}`}>{unreadMessages > 99 ? "99+" : unreadMessages}</span>}
      </RouteLink>)}
    </nav>
    <main id="main" className="app-main" tabIndex={-1}>
      {children}
      <footer>
        <span>Movie and TV data from <a href="https://www.themoviedb.org/" target="_blank" rel="noreferrer">TMDB</a>.
          Availability provided by <a href="https://www.justwatch.com/" target="_blank" rel="noreferrer">JustWatch</a>.
          This product uses the TMDB API and has no TMDB endorsement or certification.</span>
      </footer>
    </main>
  </>;
}
