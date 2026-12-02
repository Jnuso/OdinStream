import { api, apiUrl } from "./api";
import type { MediaType } from "./social";

export type ShareFriend = { user_id: string; display_name: string; handle: string };
export type TitleShare = {
  id: string;
  media_type: MediaType;
  tmdb_id: number;
  title_name: string;
  poster_path: string | null;
  release_date: string | null;
  sender_name: string;
  note: string | null;
  created_at: string;
  seen_at: string | null;
};
export type InboxCursor = { before: string; before_id: string };
type InboxPage = { items: TitleShare[]; unseen_count: number; next_cursor: InboxCursor | null };

export function titleShareUrl(mediaType: MediaType, id: number, profile?: string) {
  const url = new URL(apiUrl(`/s/${mediaType}/${id}`), window.location.origin);
  if (profile) url.searchParams.set("profile", profile);
  return url.href;
}

export function fetchShareFriends(token: string, offset: number, signal?: AbortSignal) {
  return api<{ items: ShareFriend[]; next_offset: number | null }>(`/api/me/share-friends?offset=${offset}`, token, { signal });
}

export function sendTitleShare(token: string, mediaType: MediaType, id: number, recipientIds: string[], note: string) {
  return api<{ sent: number; already_sent: number }>(`/api/titles/${mediaType}/${id}/shares`, token, {
    method: "POST", body: JSON.stringify({ recipient_ids: recipientIds, note: note.trim() || null }),
  });
}

export function fetchShares(token: string, unseenOnly: boolean, cursor: InboxCursor | null, signal?: AbortSignal) {
  const params = new URLSearchParams(unseenOnly ? { unseen_only: "true", limit: "6" } : {});
  if (cursor) {
    params.set("before", cursor.before);
    params.set("before_id", cursor.before_id);
  }
  return api<InboxPage>(`/api/me/shares${params.size ? `?${params}` : ""}`, token, { signal });
}

export function markShareSeen(token: string, id: string) {
  return api<void>(`/api/me/shares/${id}/seen`, token, { method: "POST" });
}

export function dismissShare(token: string, id: string) {
  return api<void>(`/api/me/shares/${id}`, token, { method: "DELETE" });
}
