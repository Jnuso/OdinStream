from datetime import datetime, timezone
import unittest
from unittest.mock import Mock, patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.accounts import current_user
from app.auth import AuthenticatedUser
from app.errors import APIError
from app.main import app
from app.messages import message_store
from app.security_middleware import select_rate_limit_rule
from app.settings import Settings, get_settings


ME = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
FRIEND = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
MESSAGE = UUID("dddddddd-dddd-4ddd-8ddd-dddddddddddd")
WHEN = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
SHOW = {"id": 1396, "name": "Breaking Bad", "poster_path": "/bb.jpg", "first_air_date": "2008-01-20", "overview": ""}
MOVIE = {"id": 42, "title": "A film", "poster_path": "/film.jpg", "release_date": "2026-12-01", "overview": ""}


def row(**changes):
    base = {"id": MESSAGE, "sender_id": ME, "recipient_id": FRIEND, "body": "Hi", "media_type": None, "tmdb_id": None,
            "title_name": None, "poster_path": None, "release_date": None, "season_number": None,
            "episode_number": None, "episode_name": None, "created_at": WHEN, "read_at": None}
    return base | changes


FRIEND_ROW = {"friend_id": FRIEND, "display_name": "Ben", "handle": "ben", "has_picture": False, "can_message": True}


class MessagesTests(unittest.TestCase):
    def setUp(self):
        self.store = Mock()
        app.dependency_overrides[message_store] = lambda: self.store
        app.dependency_overrides[current_user] = lambda: AuthenticatedUser(str(ME), None)
        app.dependency_overrides[get_settings] = lambda: Settings("", "", "", ("https://odin.example",))
        self.client = TestClient(app)
        self.addCleanup(app.dependency_overrides.clear)
        self.addCleanup(self.client.close)

    def send(self, payload, friend=FRIEND):
        return self.client.post(f"/api/me/conversations/{friend}/messages", json=payload)

    def test_routes_require_authentication(self):
        app.dependency_overrides.pop(current_user)
        for method, path in (("get", "/api/me/messages/unread"), ("get", "/api/me/conversations"),
                             ("get", f"/api/me/conversations/{FRIEND}/messages"),
                             ("post", f"/api/me/conversations/{FRIEND}/read")):
            with self.subTest(path=path):
                self.assertEqual(getattr(self.client, method)(path).status_code, 401)
        self.assertEqual(self.send({"body": "Hi"}).status_code, 401)
        self.store.send.assert_not_called()

    def test_sends_text_trimmed(self):
        self.store.send.return_value = row(body="Hi there")
        response = self.send({"body": "  Hi there  "})
        self.assertEqual(response.status_code, 201)
        self.store.send.assert_called_once_with(str(ME), FRIEND, "Hi there", None)
        body = response.json()
        self.assertEqual((body["body"], body["from_me"], body["title"]), ("Hi there", True, None))

    def test_attaches_a_verified_movie(self):
        self.store.send.return_value = row(body=None, media_type="movie", tmdb_id=42, title_name="A film",
                                           poster_path="/film.jpg", release_date="2026-12-01")
        with patch("app.title_shares.tmdb_get", return_value=MOVIE) as lookup:
            response = self.send({"title": {"media_type": "movie", "tmdb_id": 42}})
        self.assertEqual(response.status_code, 201)
        lookup.assert_called_once_with("/movie/42")
        title = self.store.send.call_args.args[3]
        self.assertEqual((title["name"], title["poster_path"], title["season_number"]), ("A film", "/film.jpg", None))
        self.assertEqual(response.json()["title"]["name"], "A film")

    def test_attaches_a_verified_episode_with_its_name(self):
        self.store.send.return_value = row(media_type="tv", tmdb_id=1396, title_name="Breaking Bad", season_number=2,
                                           episode_number=3, episode_name="Bit by a Dead Bee")
        season = {"episodes": [{"episode_number": 3, "name": "Bit by a Dead Bee"}]}
        with patch("app.title_shares.tmdb_get", return_value=SHOW), \
                patch("app.messages.tmdb_get", return_value=season) as season_lookup:
            response = self.send({"body": "Watch this one", "title": {"media_type": "tv", "tmdb_id": 1396,
                                                                      "season_number": 2, "episode_number": 3}})
        self.assertEqual(response.status_code, 201)
        season_lookup.assert_called_once_with("/tv/1396/season/2")
        self.assertEqual(self.store.send.call_args.args[3]["episode_name"], "Bit by a Dead Bee")
        self.assertEqual(response.json()["title"]["episode"],
                         {"season_number": 2, "episode_number": 3, "name": "Bit by a Dead Bee"})

    def test_missing_episode_or_title_is_not_sent(self):
        with patch("app.title_shares.tmdb_get", return_value=SHOW), \
                patch("app.messages.tmdb_get", return_value={"episodes": [{"episode_number": 1, "name": "Pilot"}]}):
            missing_episode = self.send({"title": {"media_type": "tv", "tmdb_id": 1396, "season_number": 1, "episode_number": 9}})
        with patch("app.title_shares.tmdb_get", side_effect=APIError(404, "catalog_not_found", "Missing")):
            missing_title = self.send({"title": {"media_type": "movie", "tmdb_id": 42}})
        self.assertEqual((missing_episode.status_code, missing_episode.json()["error"]), (404, "episode_not_found"))
        self.assertEqual((missing_title.status_code, missing_title.json()["error"]), (404, "title_not_found"))
        self.store.send.assert_not_called()

    def test_rejects_invalid_messages_before_the_store(self):
        cases = [
            {}, {"body": "   "}, {"body": "x" * 2001}, {"body": "a\x00b"}, {"body": "Hi", "extra": 1},
            {"title": {"media_type": "movie", "tmdb_id": 42, "season_number": 1, "episode_number": 1}},
            {"title": {"media_type": "tv", "tmdb_id": 1396, "season_number": 1}},
            {"title": {"media_type": "person", "tmdb_id": 1}}, {"title": {"media_type": "movie", "tmdb_id": 0}},
        ]
        for payload in cases:
            with self.subTest(payload=str(payload)[:60]):
                self.assertEqual(self.send(payload).status_code, 422)
        self.assertEqual(self.send({"body": "Hi"}, friend=ME).status_code, 422)
        self.assertEqual(self.client.post(f"/api/me/conversations/not-a-uuid/messages", json={"body": "Hi"}).status_code, 422)
        self.store.send.assert_not_called()

    def test_store_errors_pass_through(self):
        for error in (APIError(403, "message_friend_required", "Friends only."),
                      APIError(429, "message_rate_limited", "Slow down.")):
            self.store.send.side_effect = error
            with self.subTest(code=error.error):
                response = self.send({"body": "Hi"})
                self.assertEqual((response.status_code, response.json()["error"]), (error.status_code, error.error))

    def test_conversation_list_shapes_rows_and_paginates(self):
        self.store.conversations.return_value = [
            row(friend_id=FRIEND, display_name="Ben", handle="ben", has_picture=True, unread_count=2,
                can_message=True, sender_id=FRIEND, recipient_id=ME, body="Yes!"),
            row(friend_id=UUID(int=5), display_name="Cy", handle="cy", unread_count=0, can_message=False),
        ]
        response = self.client.get("/api/me/conversations?limit=1")
        self.assertEqual(response.status_code, 200)
        self.store.conversations.assert_called_once_with(str(ME), 2, 0)
        body = response.json()
        self.assertEqual(body["next_offset"], 1)
        item = body["items"][0]
        self.assertEqual(item["friend"], {"id": str(FRIEND), "display_name": "Ben", "handle": "ben", "has_picture": True})
        self.assertEqual((item["unread_count"], item["can_message"], item["last_message"]["from_me"],
                          item["last_message"]["body"]), (2, True, False, "Yes!"))

    def test_thread_pages_newest_first_with_a_cursor(self):
        self.store.friend.return_value = FRIEND_ROW
        older = datetime(2026, 12, 9, tzinfo=timezone.utc)
        self.store.thread.return_value = [row(), row(id=UUID(int=7), created_at=older), row(id=UUID(int=8))]
        response = self.client.get(f"/api/me/conversations/{FRIEND}/messages?limit=2")
        self.assertEqual(response.status_code, 200)
        self.store.thread.assert_called_once_with(str(ME), FRIEND, 3, None, None)
        body = response.json()
        self.assertEqual(len(body["items"]), 2)
        self.assertEqual(body["next_cursor"], {"before": "2026-12-09T00:00:00Z", "before_id": str(UUID(int=7))})
        self.assertTrue(body["can_message"])
        self.assertEqual(body["friend"]["display_name"], "Ben")

    def test_thread_cursor_needs_both_fields(self):
        response = self.client.get(f"/api/me/conversations/{FRIEND}/messages?before=2026-12-09T00:00:00Z")
        self.assertEqual(response.status_code, 422)
        self.store.thread.assert_not_called()

    def test_hidden_or_empty_non_friend_conversations_are_not_found(self):
        self.store.friend.return_value = None
        self.assertEqual(self.client.get(f"/api/me/conversations/{FRIEND}/messages").status_code, 404)
        self.store.friend.return_value = FRIEND_ROW | {"can_message": False}
        self.store.thread.return_value = []
        self.assertEqual(self.client.get(f"/api/me/conversations/{FRIEND}/messages").status_code, 404)
        self.store.thread.return_value = [row()]
        readable = self.client.get(f"/api/me/conversations/{FRIEND}/messages")
        self.assertEqual((readable.status_code, readable.json()["can_message"]), (200, False))

    def test_mark_read_and_unread_count(self):
        read = f"/api/me/conversations/{FRIEND}/read"
        message_id = UUID(int=7)
        self.assertEqual(self.client.post(read, json={"message_ids": [str(message_id)]}).status_code, 204)
        self.store.mark_read.assert_called_once_with(str(ME), FRIEND, [message_id])
        self.store.mark_read.reset_mock()
        for body in ({}, {"message_ids": []}, {"message_ids": ["invalid"]}, {"message_ids": [str(message_id)] * 51}):
            self.assertEqual(self.client.post(read, json=body).status_code, 422)
        self.store.mark_read.assert_not_called()
        self.store.unread_count.return_value = 4
        self.assertEqual(self.client.get("/api/me/messages/unread").json(), {"count": 4})

    def test_sending_has_its_own_rate_limit(self):
        rule = select_rate_limit_rule("POST", f"/api/me/conversations/{FRIEND}/messages")
        self.assertEqual((rule.name, rule.limit, rule.window_seconds), ("messages", 30, 60))
        self.assertEqual(select_rate_limit_rule("GET", f"/api/me/conversations/{FRIEND}/messages").name, "api_reads")


if __name__ == "__main__":
    unittest.main()
