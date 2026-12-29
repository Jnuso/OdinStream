import { api } from "./api";
import { createPageCache } from "./pageCache";

export type MediaType = "movie" | "tv";

export type Review = Post;

export type ReviewEpisode = { season_number: number; episode_number: number; name: string | null };

export type Post = {
  id: string;
  media_type: MediaType;
  tmdb_id: number;
  title_name: string;
  poster_path: string | null;
  release_date: string | null;
  rating: number;
  review: string | null;
  episode?: ReviewEpisode;
  spoiler?: boolean;
  created_at: string;
  updated_at: string;
  viewer_follows?: boolean;
  upvote_count?: number;
  viewer_upvoted?: boolean;
  author: { id: string; display_name: string; handle: string; has_picture?: boolean };
};

export type Profile = {
  id: string;
  display_name: string;
  handle: string;
  bio: string;
  has_picture?: boolean;
  post_count: number;
  follower_count: number;
  following_count: number;
  viewer_follows: boolean;
  viewer_requested?: boolean;
  follows_viewer?: boolean;
  can_view_posts?: boolean;
  visibility: "public" | "private";
};

export type TitleSummary = {
  id: number;
  media_type: MediaType;
  backdrop_path?: string | null;
  tmdb_vote_average?: number | null;
  vote_count?: number;
  popularity?: number;
  genre_ids?: number[];
  why?: string;
  name: string;
  release_date: string | null;
  overview: string;
  poster_path: string | null;
};

export type Recommendation = TitleSummary & {
  subscription_providers?: string[];
  reason: string | null;
  reason_type?: "genre" | "favorite_title" | "favorite_person" | "high_rating" | "viewing_history" | "watchlist" | null;
};

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

const avatarColors = ["olive", "rose", "blue", "sand"];
export function avatarColor(id: string) {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) % 997;
  return avatarColors[hash % avatarColors.length];
}

export async function fetchFeed(token: string, scope: "public" | "following", offset = 0): Promise<{ items: Post[]; next_offset: number | null }> {
  return api<{ items: Post[]; next_offset: number | null }>(`/api/feed?scope=${scope}&limit=30&offset=${offset}`, token);
}

export async function fetchProfile(token: string, profileId: string): Promise<Profile> {
  return api<Profile>(`/api/profiles/${profileId}`, token);
}

const pendingPictures = new Map<string, Promise<string>>();

export function fetchProfilePicture(token: string, profileId: string): Promise<string> {
  const key = JSON.stringify([token, profileId]);
  const existing = pendingPictures.get(key);
  if (existing) return existing;

  const request = api<{ jpeg: string }>(`/api/profiles/${profileId}/picture`, token)
    .then(({ jpeg }) => `data:image/jpeg;base64,${jpeg}`)
    .finally(() => pendingPictures.delete(key));
  pendingPictures.set(key, request);
  return request;
}

export type ProfilePostsPage = { items: Post[]; next_offset: number | null };

export async function fetchProfilePosts(token: string, profileId: string, offset = 0): Promise<ProfilePostsPage> {
  const query = offset ? `?offset=${offset}` : "";
  const page = await api<ProfilePostsPage>(`/api/profiles/${profileId}/posts${query}`, token);
  return { ...page, next_offset: page.next_offset ?? null };
}

export async function fetchSuggestedProfiles(token: string): Promise<Profile[]> {
  return (await api<{ items: Profile[] }>("/api/profiles?limit=5", token)).items;
}

export async function searchProfiles(token: string, query: string, limit = 20,
  signal?: AbortSignal): Promise<Profile[]> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return (await api<{ items: Profile[] }>(`/api/profiles?${params}`, token, { signal })).items;
}

export async function fetchMyProfile(token: string): Promise<Profile> {
  return api<Profile>("/api/me/profile", token);
}

export async function saveProfile(
  token: string,
  values: { display_name: string; handle: string; bio: string },
): Promise<Profile> {
  return api<Profile>("/api/me/profile", token, { method: "PATCH", body: JSON.stringify(values) });
}

export async function publishPost(
  token: string,
  title: { media_type: MediaType; id: number },
  values: { rating: number; review: string | null; spoiler?: boolean },
  episode?: ReviewEpisode,
): Promise<Post> {
  return api<Post>(reviewPath(title, episode), token, {
    method: "POST",
    body: JSON.stringify(values),
  });
}

export function reviewPath(title: { media_type: MediaType; id: number }, episode?: ReviewEpisode) {
  const titlePath = `/api/titles/${title.media_type}/${title.id}`;
  const episodePath = episode ? `/seasons/${episode.season_number}/episodes/${episode.episode_number}` : "";
  return `${titlePath}${episodePath}/posts`;
}

export function episodeLabel(episode: ReviewEpisode) {
  const number = `S${episode.season_number} E${episode.episode_number}`;
  return episode.name ? `${number} · ${episode.name}` : number;
}

export async function editPost(
  token: string,
  postId: string,
  values: { rating: number; review: string | null; spoiler?: boolean },
): Promise<Post> {
  return api<Post>(`/api/posts/${postId}`, token, { method: "PATCH", body: JSON.stringify(values) });
}

export async function removePost(token: string, postId: string): Promise<void> {
  await api<void>(`/api/posts/${postId}`, token, { method: "DELETE" });
}

export function setPostUpvote(token: string, postId: string, upvoted: boolean) {
  return api<{ upvote_count: number; viewer_upvoted: boolean }>(
    `/api/posts/${postId}/upvote`, token, { method: upvoted ? "PUT" : "DELETE" },
  );
}

export async function setFollow(token: string, profileId: string, follow: boolean): Promise<void> {
  await api<void>(`/api/profiles/${profileId}/follow`, token, { method: follow ? "PUT" : "DELETE" });
}

export type RecommendationRow = {
  personal?: boolean;
  media_type: MediaType;
  genre_id: number;
  genre: string;
  items: TitleSummary[];
};

export type RecommendationPage = {
  items?: Recommendation[];
  rows?: RecommendationRow[];
  basis: string;
  availability_incomplete?: true;
  incomplete?: true;
};

export const publicHomePicks = createPageCache(() => api<RecommendationPage>("/api/catalog/home-picks"));

export async function fetchRecommendations(token: string, streamingOnly = false): Promise<RecommendationPage> {
  const streaming = streamingOnly ? "&streaming_only=true" : "";
  return api<RecommendationPage>(`/api/me/recommendations?view=home${streaming}`, token);
}

export function createRecommendationCaches(token: string) {
  return {
    all: createPageCache(() => fetchRecommendations(token)),
    streaming: createPageCache(() => fetchRecommendations(token, true)),
  };
}


export function formatYear(releaseDate: string | null) {
  return releaseDate ? releaseDate.slice(0, 4) : "";
}
