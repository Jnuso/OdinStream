import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createLibraryCache } from "./libraryCache";
import { createPageCache } from "./pageCache";
import { createPreferencesCache } from "./preferencesCache";
import { createRecommendationCaches, fetchFeed, fetchMyProfile, fetchProfilePosts } from "./social";
import { fetchViewingStats } from "./viewingStats";
import { createTrackingCache, type TitleRef } from "./tracking";
import { createDiscovery } from "./discovery";
import { createSearchCache } from "./search";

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
  const tracking = useMemo(() => token ? createTrackingCache(token) : undefined, [token]);
  const discovery = useMemo(() => createDiscovery(token), [token]);
  const search = useMemo(() => createSearchCache(token), [token]);
  const activeSearch = useRef(search);
  useLayoutEffect(() => { activeSearch.current = search; }, [search]);
  const activeDiscovery = useRef(discovery);
  useLayoutEffect(() => { activeDiscovery.current = discovery; }, [discovery]);
  const activeTracking = useRef(tracking);
  useLayoutEffect(() => { activeTracking.current = tracking; }, [tracking]);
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
    if (activeViewer.current !== viewerId) return;
    activeSearch.current.invalidate();
    activeDiscovery.current.invalidate();
    setRecommendationVersion(value => value + 1);
  };
  return {
    library, tracking, discovery, search, preferences, activity, profile, recommendations, stats, statsVersion, socialVersion,
    libraryVersion, favoriteVersion, progressVersion, picksVersion,
    refreshSocial, refreshPicks,
    refreshTitle: async (title: TitleRef, kind: "activity" | "favorite" | "queue" | "rating") => {
      if (activeViewer.current !== viewerId) return;
      const target = activeTracking.current;
      const updated = await target?.refreshTitle(title, kind === "activity");
      if (activeViewer.current !== viewerId) return;
      if (!updated || target !== activeTracking.current) activeTracking.current?.invalidate();
      activeDiscovery.current.invalidate();
      if (kind === "favorite") setFavoriteVersion(value => value + 1);
      else {
        activeLibrary.current.invalidate();
        setLibraryVersion(value => value + 1);
      }
    },
    refreshReviews: () => {
      if (activeViewer.current !== viewerId) return;
      activeTracking.current?.index.invalidate();
      setReviewVersion(value => value + 1); refreshSocial(); refreshPicks();
    },
    refreshProgress: () => {
      if (activeViewer.current !== viewerId) return;
      setProgressVersion(value => value + 1); refreshPicks();
    },
    refreshFavorites: () => {
      if (activeViewer.current !== viewerId) return;
      activeTracking.current?.index.invalidate();
      activeDiscovery.current.invalidate();
      setFavoriteVersion(value => value + 1);
    },
    refreshLibrary: () => {
      if (activeViewer.current !== viewerId) return;
      activeTracking.current?.invalidate();
      activeDiscovery.current.invalidate();
      activeLibrary.current.invalidate(); setLibraryVersion(value => value + 1);
    },
  };
}
