import type { Route } from "./routes";
import { canPrefetchCatalog } from "./catalogCache";

// The shell, Home, Discover and quick preview stay in the initial download.
// Use the same import for a deliberate hover and a real navigation.
export const screens = {
  library: () => import("../pages/LibraryPage"),
  stats: () => import("../pages/StatisticsPage"),
  title: () => import("../pages/TitlePage"),
  "cast-crew": () => import("../pages/CastCrewPage"),
  account: () => import("../components/Account"),
  community: () => import("../components/Activity"),
  messages: () => import("../components/Messages"),
  profile: () => import("../components/Profile"),
  members: () => import("../components/CatalogSearch"),
};

export function prefetchScreen(route: Route) {
  const key = route.name === "community" && route.tab === "messages" ? "messages" :
    route.name === "search" && route.filter === "user" ? "members" : route.name;
  if (!Object.hasOwn(screens, key) || !canPrefetchCatalog()) return;
  const start = screens[key as keyof typeof screens];
  const timer = window.setTimeout(() => {
    if (canPrefetchCatalog()) void start().catch(() => {});
  }, 120);
  return () => window.clearTimeout(timer);
}
