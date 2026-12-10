import { useEffect, useState } from "react";
import { api } from "./api";
import type { MediaType } from "./social";

export type MessageEpisode = { season_number: number; episode_number: number; name: string | null };
export type MessageTitle = {
  media_type: MediaType;
  id: number;
  name: string;
  poster_path: string | null;
  release_date: string | null;
  episode: MessageEpisode | null;
};
export type Message = {
  id: string;
  sender_id: string;
  from_me: boolean;
  body: string | null;
  title: MessageTitle | null;
  created_at: string;
  read_at: string | null;
};
export type MessageFriend = { id: string; display_name: string; handle: string; has_picture?: boolean };
export type Conversation = { friend: MessageFriend; last_message: Message; unread_count: number; can_message: boolean };
export type MessageCursor = { before: string; before_id: string };
export type Thread = { friend: MessageFriend; can_message: boolean; items: Message[]; next_cursor: MessageCursor | null };
/** What to attach: a movie or show, optionally one episode of a show. */
export type Attachment = {
  media_type: MediaType;
  tmdb_id: number;
  name: string;
  poster_path: string | null;
  season_number?: number;
  episode_number?: number;
  episode_name?: string | null;
};

export function fetchConversations(token: string, offset = 0, signal?: AbortSignal) {
  return api<{ items: Conversation[]; next_offset: number | null }>(`/api/me/conversations?offset=${offset}`, token, { signal });
}

export function fetchThread(token: string, friendId: string, cursor: MessageCursor | null, signal?: AbortSignal) {
  const params = new URLSearchParams(cursor ? { before: cursor.before, before_id: cursor.before_id } : {});
  return api<Thread>(`/api/me/conversations/${friendId}/messages${params.size ? `?${params}` : ""}`, token, { signal });
}

export function sendMessage(token: string, friendId: string, body: string, attachment: Attachment | null) {
  const title = attachment ? {
    media_type: attachment.media_type, tmdb_id: attachment.tmdb_id,
    ...(attachment.season_number !== undefined && attachment.episode_number !== undefined
      ? { season_number: attachment.season_number, episode_number: attachment.episode_number } : {}),
  } : null;
  return api<Message>(`/api/me/conversations/${friendId}/messages`, token, {
    method: "POST", body: JSON.stringify({ body: body.trim() || null, ...(title ? { title } : {}) }),
  });
}

export function markConversationRead(token: string, friendId: string, messageIds: string[], signal?: AbortSignal) {
  return api<void>(`/api/me/conversations/${friendId}/read`, token, {
    method: "POST", body: JSON.stringify({ message_ids: messageIds }), signal,
  });
}

export function fetchUnreadMessages(token: string, signal?: AbortSignal) {
  return api<{ count: number }>("/api/me/messages/unread", token, { signal });
}

export function episodeLabel(episode: { season_number: number; episode_number: number; name?: string | null }) {
  return `S${episode.season_number} E${episode.episode_number}${episode.name ? ` · ${episode.name}` : ""}`;
}

/** Polls the unread message count for the navigation badge, like the share inbox. */
export function useUnreadMessages(token: string | null, viewerId: string, version: number) {
  const [snapshot, setSnapshot] = useState<{ viewerId: string; count: number }>();
  useEffect(() => {
    if (!token) return;
    const accessToken = token;
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const result = await fetchUnreadMessages(accessToken, controller.signal);
        if (!controller.signal.aborted) setSnapshot({ viewerId, count: result.count ?? 0 });
      } catch {
        // The Messages page shows its own errors; the badge just keeps its last value.
      } finally {
        pending = false;
      }
    }
    void refresh();
    const interval = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, viewerId, version]);
  return token && snapshot?.viewerId === viewerId ? snapshot.count : 0;
}
