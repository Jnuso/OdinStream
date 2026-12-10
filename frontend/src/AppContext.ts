import { createContext, useContext, type ReactNode } from "react";
import type { useAppCaches } from "./data/useAppCaches";
import type { useFollowRequests } from "./data/useFollowRequests";
import type { useUnseenShares } from "./data/useUnseenShares";
import type { Review, ReviewEpisode, TitleSummary } from "./data/social";

type AppModel = {
  token: string | null;
  viewerId: string;
  signedIn: boolean;
  caches: ReturnType<typeof useAppCaches>;
  unseenShares: ReturnType<typeof useUnseenShares>;
  unreadMessages: number;
  requests: ReturnType<typeof useFollowRequests>;
  shareToken: string | null;
  refreshShares: () => void;
  refreshMessages: () => void;
  openLibraryImport: () => void;
  editReview: (post: Review) => void;
  writeReview: (title: TitleSummary, episode?: ReviewEpisode) => void;
  account: (embedded?: boolean) => ReactNode;
};

export const AppContext = createContext<AppModel | null>(null);

export function useAppContext() {
  const context = useContext(AppContext);
  if (!context) throw new Error("A route requires an AppContext provider.");
  return context;
}
