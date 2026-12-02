import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Page } from "../data/navigation";
import { avatarColor, initials, type Profile } from "../data/social";
import { RequestBadge } from "./FollowRequests";
import { UnseenShareBadge } from "./ShareInbox";
import NavIcon from "./NavIcon";
import BrandWordmark from "./BrandWordmark";

const tabs = [
  { page: "home", label: "Home", icon: "home" },
  { page: "library", label: "Library", icon: "library" },
  { page: "feed", label: "Activity", icon: "feed" },
  { page: "profile", label: "Profile", icon: "profile" },
] as const;

export default function AppShell({ page, query, signedIn, me, requestCount, hasMore, unseenShares,
  onNavigate, onSearch, onProfile, onSettings, onFollowRequests, onSignOut, children }: {
  page: Page;
  query: string;
  signedIn: boolean;
  me: Profile | null;
  requestCount: number;
  hasMore: boolean;
  unseenShares: number;
  onNavigate: (page: Page) => void;
  onSearch: (query: string) => void;
  onProfile: () => void;
  onSettings: () => void;
  onFollowRequests?: () => void;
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

  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) closeMenu();
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);

  return <>
    <a className="skip-link" href="#main" onClick={event => {
      event.preventDefault();
      document.getElementById("main")?.focus();
    }}>Skip to content</a>
    <header className="app-topbar">
      <a className="app-brand" href="#/home" aria-label="OdinStream" onClick={event => {
        event.preventDefault();
        onNavigate("home");
      }}><BrandWordmark /></a>
      <form className="app-search" role="search" onSubmit={event => {
        event.preventDefault();
        if (draft.trim()) onSearch(draft.trim());
      }}>
        <input id="catalog-query" type="search" aria-label="Search catalog"
          placeholder="Search titles or people" maxLength={200}
          value={draft} onChange={event => setDraft(event.target.value)} />
        <button aria-label="Search" type="submit"><NavIcon name="search" /></button>
      </form>
      {signedIn ? <details className="avatar-menu" ref={menu} onKeyDown={event => {
        if (event.key === "Escape" && menu.current?.open) {
          closeMenu();
          menu.current.querySelector("summary")?.focus();
        }
      }}>
        <summary aria-label={`${avatarInitials ? `${avatarInitials}, ` : ""}Profile menu${pendingLabel}`}>
          <span aria-hidden="true" className={`avatar ${me ? avatarColor(me.id) : "blue"}`}>{avatarInitials ?? <NavIcon name="profile" />}</span>
          <RequestBadge count={requestCount} hasMore={hasMore} />
        </summary>
        <div className="avatar-menu-panel">
          <button onClick={() => { closeMenu(); onProfile(); }}>Profile</button>
          <div className="avatar-menu-settings">
            <button onClick={() => { closeMenu(); onSettings(); }}>Settings</button>
            {requestCount > 0 && onFollowRequests && <button type="button" className="avatar-menu-requests"
              aria-label={`Follow requests${pendingLabel}`} onClick={() => { closeMenu(); onFollowRequests(); }}>
              <RequestBadge count={requestCount} hasMore={hasMore} />
            </button>}
          </div>
          <button onClick={() => { closeMenu(); onSignOut(); }}>Sign out</button>
        </div>
      </details> : <button className="secondary app-sign-in" onClick={() => onNavigate("account")}>Sign in</button>}
    </header>
    <nav className="app-navigation" aria-label="Main navigation">
      {tabs.map(tab => <button key={tab.page} aria-current={page === tab.page || page === "stats" && tab.page === "library" ? "page" : undefined}
        onClick={() => onNavigate(tab.page)}>
        <NavIcon name={tab.icon} /><span>{tab.label}</span>
        {tab.page === "feed" && <UnseenShareBadge count={unseenShares} />}
      </button>)}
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
