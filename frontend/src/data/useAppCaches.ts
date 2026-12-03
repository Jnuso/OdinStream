import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createLibraryCache } from "./libraryCache";
import { createPageCache } from "./pageCache";
import { createPreferencesCache } from "./preferencesCache";
import { createRecommendationCaches, fetchFeed, fetchMyProfile, fetchProfilePosts } from "./social";
import { fetchViewingStats } from "./viewingStats";

export function useAppCaches(token: string | null, viewerId: string, feed: "following" | "public") {
  const activeViewer = useRef(viewerId);
  useLayoutEffect(() => { activeViewer.current = viewerId; }, [viewerId]);
  const [socialVersion, setSocialVersion] = useState(0);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [favoriteVersion, setFavoriteVersion] = useState(0);
  const [recommendationVersion, setRecommendationVersion] = useState(0);
  const [progressVersion, setProgressVersion] = useState(0);
  const [reviewVersion, setReviewVersion] = useState(0);

  const library = useMemo(() => createLibraryCache(token), [token]);
  const activeLibrary = useRef(library);
  useLayoutEffect(() => { activeLibrary.current = library; }, [library]);
  const preferences = useMemo(() => token ? createPreferencesCache(token) : undefined, [token]);
  const activityKey = useMemo(() => ({ token, feed, socialVersion }), [token, feed, socialVersion]);
  const activity = useMemo(() => createPageCache(() => fetchFeed(activityKey.token!, activityKey.feed)), [activityKey]);
  const profileKey = useMemo(() => ({ token, viewerId, socialVersion }), [token, viewerId, socialVersion]);
  const profile = useMemo(() => ({
    summary: createPageCache(() => fetchMyProfile(profileKey.token!)),
    posts: createPageCache(() => fetchProfilePosts(profileKey.token!, profileKey.viewerId)),
  }), [profileKey]);
  const picksVersion = libraryVersion + favoriteVersion + recommendationVersion;
  const picksKey = useMemo(() => ({ token, picksVersion }), [token, picksVersion]);
  const recommendations = useMemo(() => picksKey.token ? createRecommendationCaches(picksKey.token) : undefined, [picksKey]);
  const statsVersion = libraryVersion + progressVersion + reviewVersion;
  const statsKey = useMemo(() => ({ token, statsVersion }), [token, statsVersion]);
  const stats = useMemo(() => createPageCache(() => fetchViewingStats(statsKey.token!)), [statsKey]);

  const refreshSocial = () => {
    if (activeViewer.current === viewerId) setSocialVersion(value => value + 1);
  };
  const refreshPicks = () => {
    if (activeViewer.current === viewerId) setRecommendationVersion(value => value + 1);
  };
  return {
    library, preferences, activity, profile, recommendations, stats, statsVersion, socialVersion, libraryVersion, favoriteVersion, progressVersion,
    refreshSocial, refreshPicks,
    refreshReviews: () => {
      if (activeViewer.current !== viewerId) return;
      setReviewVersion(value => value + 1); refreshSocial(); refreshPicks();
    },
    refreshProgress: () => {
      if (activeViewer.current !== viewerId) return;
      setProgressVersion(value => value + 1); refreshPicks();
    },
    refreshFavorites: () => {
      if (activeViewer.current === viewerId) setFavoriteVersion(value => value + 1);
    },
    refreshLibrary: () => {
      if (activeViewer.current !== viewerId) return;
      activeLibrary.current.invalidate(); setLibraryVersion(value => value + 1);
    },
  };
}
