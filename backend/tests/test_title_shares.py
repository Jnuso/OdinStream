from datetime import datetime, timezone
import unittest
from unittest.mock import Mock, patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.accounts import current_user
from app.auth import AuthenticatedUser
from app.errors import APIError
from app.main import app
from app.security_middleware import select_rate_limit_rule
from app.settings import Settings, get_settings
from app.title_shares import share_store


SENDER = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
FRIEND = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
OTHER = UUID("cccccccc-cccc-4ccc-8ccc-cccccccccccc")
SHARE = UUID("dddddddd-dddd-4ddd-8ddd-dddddddddddd")
MOVIE = {"id": 42, "title": 'A "film" & friends', "poster_path": "/film.jpg",
         "overview": '<script>alert("no")</script>', "release_date": "2026-12-01"}


class TitleSharesTests(unittest.TestCase):
    def setUp(self):
        self.store = Mock()
        app.dependency_overrides[share_store] = lambda: self.store
        app.dependency_overrides[current_user] = lambda: AuthenticatedUser(str(SENDER), None)
        app.dependency_overrides[get_settings] = lambda: Settings("", "", "", ("https://odin.example",))
        self.client = TestClient(app)
        self.addCleanup(app.dependency_overrides.clear)
        self.addCleanup(self.client.close)

    def test_public_preview_uses_metadata_and_a_configured_frontend(self):
        app.dependency_overrides.pop(current_user)
        with patch("app.title_shares.tmdb_get", return_value=MOVIE) as lookup:
            response = self.client.get("/s/movie/42", headers={"Host": "untrusted.example"})
        self.assertEqual(response.status_code, 200)
        self.assertIn('property="og:title" content="A &quot;film&quot; &amp; friends"', response.text)
        self.assertIn('property="og:image" content="https://image.tmdb.org/t/p/w500/film.jpg"', response.text)
        self.assertIn("&lt;script&gt;", response.text)
        self.assertNotIn("<script>", response.text)
        self.assertIn('content="0;url=https://odin.example/#/title/movie/42"', response.text)
        self.assertNotIn("untrusted.example", response.text)
        lookup.assert_called_once_with("/movie/42")

    def test_preview_passes_a_valid_profile_to_the_title_without_reading_account_data(self):
        with patch("app.title_shares.tmdb_get", return_value=MOVIE):
            response = self.client.get("/s/movie/42", params={"profile": str(SENDER).upper()})
            invalid = self.client.get("/s/movie/42", params={"profile": '"><img src=x>'})
        self.assertEqual(response.status_code, 200)
        self.assertIn(f'0;url=https://odin.example/#/title/movie/42?profile={SENDER}', response.text)
        self.assertEqual(invalid.status_code, 200)
        self.assertIn('0;url=https://odin.example/#/title/movie/42"', invalid.text)
        self.assertNotIn("<img src=x>", invalid.text)
        self.assertEqual(self.store.mock_calls, [])

    def test_public_preview_handles_a_missing_poster_and_invalid_title(self):
        with patch("app.title_shares.tmdb_get", return_value={"id": 42, "name": "A show", "poster_path": "//untrusted.example"}):
            response = self.client.get("/s/tv/42")
        self.assertEqual(response.status_code, 200)
        self.assertIn("#/title/tv/42", response.text)
        self.assertNotIn("og:image", response.text)
        self.assertEqual(self.client.get("/s/person/42").status_code, 422)
        self.assertEqual(self.client.get("/s/movie/0").status_code, 422)

    def test_private_routes_require_authentication(self):
        app.dependency_overrides.pop(current_user)
        for method, path in [("GET", "/api/me/shares"), ("GET", "/api/me/share-friends"),
                             ("POST", f"/api/me/shares/{SHARE}/seen"), ("DELETE", f"/api/me/shares/{SHARE}")]:
            self.assertEqual(self.client.request(method, path).status_code, 401)
        self.assertEqual(self.client.post("/api/titles/movie/42/shares", json={"recipient_ids": [str(FRIEND)]}).status_code, 401)
        self.assertEqual(self.store.mock_calls, [])

    def test_send_validates_and_deduplicates_recipients_and_verifies_tmdb(self):
        self.store.send.return_value = 1
        with patch("app.title_shares.tmdb_get", return_value=MOVIE) as lookup:
            response = self.client.post("/api/titles/movie/42/shares", json={
                "recipient_ids": [str(OTHER), str(FRIEND), str(FRIEND)], "note": "  Give it a try!  ",
            })
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json(), {"sent": 1, "already_sent": 1})
        self.assertEqual(response.headers["x-ratelimit-limit"], "20")
        lookup.assert_called_once_with("/movie/42")
        self.store.send.assert_called_once_with(str(SENDER), [FRIEND, OTHER], "movie", 42, {
            "name": MOVIE["title"], "poster_path": "/film.jpg", "release_date": "2026-12-01", "overview": MOVIE["overview"],
        }, "Give it a try!")

    def test_unverified_title_and_invalid_inputs_do_not_send(self):
        with patch("app.title_shares.tmdb_get", return_value={**MOVIE, "id": 100}) as lookup:
            for payload in [{"recipient_ids": [str(SENDER)]}, {"recipient_ids": []},
                            {"recipient_ids": [str(FRIEND)], "note": "x" * 281},
                            {"recipient_ids": [str(FRIEND)] * 11}]:
                self.assertEqual(self.client.post("/api/titles/movie/42/shares", json=payload).status_code, 422)
            lookup.assert_not_called()
            self.assertEqual(self.client.post("/api/titles/movie/42/shares", json={"recipient_ids": [str(FRIEND)]}).status_code, 502)
        self.store.send.assert_not_called()

    def test_send_propagates_friend_and_recipient_quota_errors(self):
        with patch("app.title_shares.tmdb_get", return_value=MOVIE):
            for status, code in [(403, "share_friend_required"), (429, "share_recipient_limit")]:
                self.store.send.side_effect = APIError(status, code, "Cannot send this title.")
                response = self.client.post("/api/titles/movie/42/shares", json={"recipient_ids": [str(FRIEND)]})
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json()["error"], code)
        rule = select_rate_limit_rule("POST", "/api/titles/tv/123/shares/")
        self.assertEqual((rule.limit, rule.window_seconds), (20, 60))

    def test_inbox_paginates_and_routes_actions_for_the_authenticated_viewer(self):
        created_at = datetime(2026, 12, 1, tzinfo=timezone.utc)
        self.store.inbox.return_value = ([{"id": SHARE, "created_at": created_at}, {"id": OTHER}], 7)
        response = self.client.get("/api/me/shares?limit=1&unseen_only=true")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        self.assertEqual(response.json()["unseen_count"], 7)
        self.assertEqual(response.json()["next_cursor"]["before_id"], str(SHARE))
        self.store.inbox.assert_called_with(str(SENDER), 2, True, None, None)
        self.assertEqual(self.client.get("/api/me/shares", params=response.json()["next_cursor"]).status_code, 200)
        self.store.inbox.assert_called_with(str(SENDER), 31, False, created_at, SHARE)
        self.assertEqual(self.client.get(f"/api/me/shares?before_id={SHARE}").status_code, 422)
        self.assertEqual(self.client.post(f"/api/me/shares/{SHARE}/seen").status_code, 204)
        self.store.mark_seen.assert_called_once_with(str(SENDER), SHARE)
        self.assertEqual(self.client.delete(f"/api/me/shares/{SHARE}").status_code, 204)
        self.store.dismiss.assert_called_once_with(str(SENDER), SHARE)

    def test_rejects_incomplete_or_invalid_inbox_cursors_before_querying(self):
        valid_time = "2026-12-01T12:00:00Z"
        for params in (
            {"before": valid_time},
            {"before_id": str(SHARE)},
            {"before": "2026-12-01T12:00:00", "before_id": str(SHARE)},
            {"before": valid_time, "before_id": "not-a-uuid"},
            {"limit": 0},
            {"limit": 51},
        ):
            with self.subTest(params=params):
                self.assertEqual(self.client.get("/api/me/shares", params=params).status_code, 422)
        self.store.inbox.assert_not_called()

    def test_empty_and_exact_size_inbox_pages_have_no_cursor(self):
        created_at = datetime(2026, 12, 1, tzinfo=timezone.utc)
        for items in ([], [{"id": SHARE, "created_at": created_at}]):
            with self.subTest(count=len(items)):
                self.store.inbox.return_value = (items, 0)
                response = self.client.get("/api/me/shares", params={"limit": 1})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(len(response.json()["items"]), len(items))
                self.assertIsNone(response.json()["next_cursor"])

    def test_all_duplicate_shares_report_no_new_deliveries(self):
        self.store.send.return_value = 0
        with patch("app.title_shares.tmdb_get", return_value=MOVIE):
            response = self.client.post("/api/titles/movie/42/shares", json={
                "recipient_ids": [str(FRIEND), str(FRIEND)],
            })
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json(), {"sent": 0, "already_sent": 1})

    def test_friend_picker_paginates(self):
        self.store.friends.return_value = [{"user_id": FRIEND, "display_name": "Friend", "handle": "friend"}, {"user_id": OTHER}]
        response = self.client.get("/api/me/share-friends?offset=5&limit=1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"items": [{"user_id": str(FRIEND), "display_name": "Friend", "handle": "friend"}], "next_offset": 6})
        self.store.friends.assert_called_once_with(str(SENDER), 2, 5)
