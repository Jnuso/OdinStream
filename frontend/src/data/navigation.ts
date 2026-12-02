import { useSyncExternalStore } from "react";
import type { MediaType } from "./social";

export type Page = "home" | "search" | "library" | "stats" | "account" | "feed" | "profile";
export type ProfileSection = "overview" | "settings";
export const profileSettingsSections = ["profile", "recommendations", "people", "data", "account"] as const;
export type ProfileSettingsSection = typeof profileSettingsSections[number];
type TitleSelection = { media_type: MediaType; id: number };
type Navigation = {
  page: Page;
  feed: "following" | "public";
  profileId: string;
  profileSection?: ProfileSection;
  profileSettingsSection?: ProfileSettingsSection;
  searchQuery?: string;
  inbox?: boolean;
  linkedTitle?: TitleSelection;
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
  stats: "stats",
  account: "account",
  profile: "profile",
  feed: "feed",
  activity: "feed",
};

export function useNavigation() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const [path, query] = hash.slice(1).split("?");
  const [, section, profileId, profileTab, settingsPanel] = (path ?? "").split("/");
  const titleMatch = /^\/title\/(movie|tv)\/([1-9]\d{0,9})\/?$/.exec(path ?? "");
  const titleId = titleMatch ? Number(titleMatch[2]) : 0;
  const params = new URLSearchParams(query);
  const route: Navigation = {
    page: Object.hasOwn(sections, section) ? sections[section] : "home",
    feed: params.get("feed") === "public" ? "public" : "following",
    profileId: profileId === "me" || /^[0-9a-f-]{36}$/i.test(profileId ?? "") ? profileId : "me",
    profileSection: profileTab === "tastes" || profileTab === "settings" ? "settings" : "overview",
    profileSettingsSection: profileTab === "tastes" ? "recommendations" : profileTab === "settings"
      ? profileSettingsSections.find(panel => panel === settingsPanel) : undefined,
    searchQuery: params.get("q")?.trim().slice(0, 200) ?? "",
    inbox: (section === "activity" || section === "feed") && params.get("feed") === "inbox",
    linkedTitle: titleMatch && titleId <= 2147483647 ? { media_type: titleMatch[1] as MediaType, id: titleId } : undefined,
  };
  function navigate(next: Navigation, replace = false) {
    const settingsPath = next.profileSection === "settings"
      ? `/settings${next.profileSettingsSection ? `/${next.profileSettingsSection}` : ""}` : "";
    const target = next.linkedTitle ? `/title/${next.linkedTitle.media_type}/${next.linkedTitle.id}` : next.page === "profile"
      ? `/profile/${next.profileId || "me"}${settingsPath}`
      : next.page === "feed" ? "/activity" : `/${next.page}`;
    const params = new URLSearchParams();
    if (next.page === "feed" && next.inbox) params.set("feed", "inbox");
    else if (next.feed === "public") params.set("feed", next.feed);
    if (next.page === "search" && next.searchQuery) params.set("q", next.searchQuery);
    const nextHash = `#${params.size ? `${target}?${params}` : target}`;
    if (replace) {
      window.history.replaceState(window.history.state, "", nextHash);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    } else window.location.hash = nextHash;
  }
  return { ...route, navigate };
}
