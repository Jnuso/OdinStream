import { useSyncExternalStore } from "react";

export type Page = "home" | "search" | "library" | "account" | "feed" | "profile";
export type ProfileSection = "reviews" | "tastes" | "settings";
type Navigation = {
  page: Page;
  feed: "following" | "public";
  profileId: string;
  profileSection?: ProfileSection;
  searchQuery?: string;
};

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

const sections: Record<string, Page> = {
  home: "home",
  featured: "home",
  search: "search",
  discover: "home",
  library: "library",
  account: "account",
  profile: "profile",
  feed: "feed",
  activity: "feed",
};

export function useNavigation() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const [path, query] = hash.slice(1).split("?");
  const [, section, profileId, profileTab] = (path ?? "").split("/");
  const params = new URLSearchParams(query);
  const route: Navigation = {
    page: Object.hasOwn(sections, section) ? sections[section] : "home",
    feed: params.get("feed") === "public" ? "public" : "following",
    profileId: profileId === "me" || /^[0-9a-f-]{36}$/i.test(profileId ?? "") ? profileId : "me",
    profileSection: profileTab === "tastes" || profileTab === "settings" ? profileTab : "reviews",
    searchQuery: params.get("q")?.trim().slice(0, 200) ?? "",
  };
  function navigate(next: Navigation) {
    const target = next.page === "profile"
      ? `/profile/${next.profileId || "me"}${next.profileSection && next.profileSection !== "reviews" ? `/${next.profileSection}` : ""}`
      : next.page === "feed" ? "/activity" : `/${next.page}`;
    const params = new URLSearchParams();
    if (next.feed === "public") params.set("feed", next.feed);
    if (next.page === "search" && next.searchQuery) params.set("q", next.searchQuery);
    window.location.hash = params.size ? `${target}?${params}` : target;
  }
  return { ...route, navigate };
}
