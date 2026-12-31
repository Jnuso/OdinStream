import base64
import time
import unittest
from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import patch
from uuid import UUID, uuid4

import jwt
from fastapi.testclient import TestClient
from simplejpeg import decode_jpeg, encode_jpeg

from app.errors import APIError
from app.main import app
from app.settings import Settings, get_settings
from app.social import shape_post, social_store


class FakeStore:
    """Minimal in-memory stand-in for the Postgres store."""

    def __init__(self):
        self.posts = {}
        self.follows = set()
        self.profile_rows = {}
        self.pictures = {}
        self.searches = []

    def profile_picture(self, viewer_id, profile_id):
        return self.pictures.get(profile_id)

    def update_profile_picture(self, user_id, picture):
        self.pictures[user_id] = picture

    def profile(self, viewer_id, profile_id):
        row = self.profile_rows.get(profile_id)
        if row is None:
            raise APIError(404, "profile_not_found", "Profile not found.")
        return {**row, "viewer_follows": (viewer_id, profile_id) in self.follows}

    def profiles(self, viewer_id, limit):
        return [self.profile(viewer_id, key) for key in list(self.profile_rows)[:limit]
                if key != viewer_id]

    def search_profiles(self, viewer_id, query, limit):
        self.searches.append((viewer_id, query, limit))
        needle = query.lower()
        return [self.profile(viewer_id, key) for key, row in self.profile_rows.items()
                if needle in row["handle"].lower() or needle in row["display_name"].lower()][:limit]

    def update_profile(self, user_id, display_name, handle, bio):
        self.profile_rows[user_id] = {"id": user_id, "display_name": display_name, "handle": handle, "bio": bio}
        return self.profile(user_id, user_id)

    def feed(self, user_id, scope, limit, offset):
        rows = [row for row in self.posts.values()
                if scope == "public" or row["author_id"] == user_id
                or row["author_id"] in self.following_ids(user_id)]
        ordered = sorted(rows, key=lambda row: row["created_at"], reverse=True)[offset:offset + limit]
        return [shape_post(row) for row in ordered]

    def posts_by_author(self, user_id, profile_id, limit, offset):
        return [shape_post(row) for row in self.posts.values()
                if row["author_id"] == profile_id][offset:offset + limit]

    def posts_for_title(self, user_id, media_type, tmdb_id, limit, episode=None):
        scope = episode or (None, None)
        items = [{**shape_post(row), "viewer_follows": (user_id, row["author_id"]) in self.follows}
                 for row in self.posts.values() if row["media_type"] == media_type and row["tmdb_id"] == tmdb_id
                 and (row.get("season_number"), row.get("episode_number")) == scope]
        ratings = [item["rating"] for item in items if item["viewer_follows"]]
        return {"items": items[:limit], "following": {
            "count": len(ratings), "average": sum(ratings) / len(ratings) if ratings else None,
        }}

    def create(self, user_id, media_type, tmdb_id, title, rating, review, spoiler=False, *, episode=None):
        scope = (episode["season_number"], episode["episode_number"]) if episode else (None, None)
        if any(row["author_id"] == user_id and row["media_type"] == media_type
               and row["tmdb_id"] == tmdb_id and (row.get("season_number"), row.get("episode_number")) == scope
               for row in self.posts.values()):
            raise APIError(409, "duplicate_post", "You already posted about this review target.")
        post_id = str(uuid4())
        row = {"id": post_id, "media_type": media_type, "tmdb_id": tmdb_id, "title_name": title["name"],
               "poster_path": title["poster_path"], "release_date": title["release_date"],
               "rating": rating, "review": review, "spoiler": spoiler,
               "created_at": datetime.now(timezone.utc), "updated_at": datetime.now(timezone.utc),
               "author_id": user_id, "author_name": "Tester", "author_handle": "tester"}
        if episode:
            row.update(season_number=scope[0], episode_number=scope[1], episode_name=episode["name"])
        self.posts[post_id] = row
        return shape_post(row)

    def update(self, user_id, post_id, rating, review, spoiler=None):
        row = self.posts.get(str(post_id))
        if row is None or row["author_id"] != user_id:
            raise APIError(404, "post_not_found", "Post not found.")
        row.update(rating=rating, review=review)
        if spoiler is not None:
            row["spoiler"] = spoiler
        return shape_post(row)

    def delete(self, user_id, post_id):
        row = self.posts.get(str(post_id))
        if row is None or row["author_id"] != user_id:
            raise APIError(404, "post_not_found", "Post not found.")
        self.posts.pop(str(post_id))

    def follow(self, user_id, profile_id):
        if profile_id not in self.profile_rows:
            raise APIError(404, "profile_not_found", "Profile not found.")
        self.follows.add((user_id, profile_id))

    def unfollow(self, user_id, profile_id):
        self.follows.discard((user_id, profile_id))

    def following_ids(self, user_id):
        return [followee for follower, followee in self.follows if follower == user_id]


class SocialTest(unittest.TestCase):
    def setUp(self):
        self.secret = "a-test-secret-that-is-longer-than-32-bytes"
        self.settings = Settings("https://example.supabase.co", self.secret, "", ())
        self.store = FakeStore()
        app.dependency_overrides[get_settings] = lambda: self.settings
        app.dependency_overrides[social_store] = lambda: self.store
        self.client = TestClient(app, client=(self.id(), 50000))
        self.user_a, self.user_b = str(uuid4()), str(uuid4())
        self.store.profile_rows[self.user_a] = {"id": self.user_a, "display_name": "Ada", "handle": "ada.111111", "bio": ""}
        self.store.profile_rows[self.user_b] = {"id": self.user_b, "display_name": "Grace", "handle": "grace.222222", "bio": ""}

    def tearDown(self):
        app.dependency_overrides.clear()

    def headers(self, user):
        token = jwt.encode({"sub": user, "aud": "authenticated", "iss": self.settings.issuer,
                            "exp": int(time.time()) + 600, "role": "authenticated"}, self.secret, algorithm="HS256")
        return {"Authorization": "Bearer " + token}

    def publish(self, user, rating=5, review="Great.", **extra):
        with patch("app.social.tmdb_get", return_value={"id": 603, "title": "The Matrix",
                                                        "poster_path": "/poster.jpg", "release_date": "1999-03-31"}):
            return self.client.post("/api/titles/movie/603/posts", headers=self.headers(user),
                                    json={"rating": rating, "review": review, **extra})

    def test_upvote_requires_auth_and_returns_the_shared_count(self):
        post_id = uuid4()
        url = f"/api/posts/{post_id}/upvote"
        vote = {"upvote_count": 3, "viewer_upvoted": True}
        with patch.object(self.store, "set_upvote", create=True, return_value=vote) as upvote:
            self.assertEqual(self.client.put(url).status_code, 401)
            upvote.assert_not_called()
            response = self.client.put(url, headers=self.headers(self.user_b))
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), vote)
            upvote.assert_called_once_with(self.user_b, post_id, True)

    def test_remove_upvote_requires_auth_and_returns_the_shared_count(self):
        post_id = uuid4()
        url = f"/api/posts/{post_id}/upvote"
        vote = {"upvote_count": 2, "viewer_upvoted": False}
        with patch.object(self.store, "set_upvote", create=True, return_value=vote) as upvote:
            self.assertEqual(self.client.delete(url).status_code, 401)
            upvote.assert_not_called()
            response = self.client.delete(url, headers=self.headers(self.user_b))
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), vote)
            upvote.assert_called_once_with(self.user_b, post_id, False)

    def test_report_requires_auth_and_uses_the_verified_viewer(self):
        post_id = uuid4()
        url = f"/api/posts/{post_id}/report"
        with patch.object(self.store, "report", create=True) as report:
            self.assertEqual(self.client.put(url).status_code, 401)
            report.assert_not_called()
            response = self.client.put(url, headers=self.headers(self.user_b))
            self.assertEqual(response.status_code, 204)
            report.assert_called_once_with(self.user_b, UUID(str(post_id)))

    def test_profile_picture_requires_auth_and_replaces_only_the_callers_picture(self):
        upload = "/api/me/profile/picture"
        own = f"/api/profiles/{self.user_a}/picture"
        other = f"/api/profiles/{self.user_b}/picture"
        headers = self.headers(self.user_a)
        self.assertEqual(self.client.get(own, headers=headers).status_code, 404)
        self.assertEqual(self.client.put(upload, json={"jpeg": "/9j//9k="}).status_code, 401)
        saved = []
        def marker(code, payload):
            return bytes([255, code]) + (len(payload) + 2).to_bytes(2, "big") + payload

        metadata = (marker(0xe1, b"Exif\0\0private author") + marker(0xfe, b"private comment")
                    + marker(0xe2, b"ICC_PROFILE\0\x01\x01private profile")
                    + marker(0xe1, b"http://ns.adobe.com/xap/1.0/\0private XMP"))
        for color in ([255, 0, 0], [0, 0, 255]):
            source = encode_jpeg(memoryview(bytearray(color * 256)).cast("B", (16, 16, 3)))
            uploaded = source[:2] + metadata + source[2:] + b"private trailer"
            jpeg = base64.b64encode(uploaded).decode("ascii")
            self.assertEqual(self.client.put(upload, headers=headers, json={"jpeg": jpeg}).status_code, 204)
            result = self.client.get(own, headers=self.headers(self.user_b))
            self.assertEqual(result.status_code, 200)
            stored = base64.b64decode(result.json()["jpeg"])
            self.assertEqual(self.store.pictures[self.user_a], stored)
            self.assertNotIn(b"private", stored)
            photo = decode_jpeg(stored)
            self.assertEqual(photo.shape, (16, 16, 3))
            self.assertLessEqual(max(abs(int(a)-b) for a, b in zip(photo[0, 0], color)), 3)
            for tag in (b"Exif", b"ICC_PROFILE", b"adobe.com/xap", b"\xff\xfe"):
                self.assertNotIn(tag, stored)
            saved.append(stored)
        self.assertNotEqual(saved[0], saved[1])
        self.assertEqual(self.client.get(own).status_code, 401)
        self.assertEqual(self.client.get(other, headers=headers).status_code, 404)
        for invalid in ("invalid!", "/9j//9k="):
            self.assertEqual(self.client.put(upload, headers=headers, json={"jpeg": invalid}).status_code, 422)
        for height, width in ((192, 191), (193, 193)):
            encoded = encode_jpeg(memoryview(bytearray(height * width * 3)).cast("B", (height, width, 3)))
            with patch("simplejpeg.decode_jpeg") as decode:
                bad = base64.b64encode(encoded).decode("ascii")
                self.assertEqual(self.client.put(upload, headers=headers, json={"jpeg": bad}).status_code, 422)
                decode.assert_not_called()
        bad = base64.b64encode(saved[0][:-8]).decode("ascii")
        self.assertEqual(self.client.put(upload, headers=headers, json={"jpeg": bad}).status_code, 422)
        self.assertEqual(self.store.pictures[self.user_a], saved[-1])

    def test_database_decimal_ratings_are_json_numbers(self):
        self.assertEqual(self.publish(self.user_a, rating=4.5).status_code, 201)
        row = next(iter(self.store.posts.values()))
        # PostgreSQL NUMERIC values arrive through psycopg as Decimal.
        row["rating"] = Decimal("4.5")
        self.assertIsInstance(shape_post(row)["rating"], float)
        for path in ("/api/feed", f"/api/profiles/{self.user_a}/posts", "/api/titles/movie/603/posts"):
            with self.subTest(path=path):
                response = self.client.get(path, headers=self.headers(self.user_a))
                self.assertEqual(response.status_code, 200)
                rating = response.json()["items"][0]["rating"]
                self.assertIsInstance(rating, (int, float))
                self.assertEqual(rating, 4.5)

    def test_requires_auth(self):
        self.assertEqual(self.client.get("/api/feed").status_code, 401)
        self.assertEqual(self.client.post("/api/titles/movie/603/posts", json={"rating": 5}).status_code, 401)

    def test_publish_edit_and_delete_own_post(self):
        created = self.publish(self.user_a)
        self.assertEqual(created.status_code, 201)
        body = created.json()
        self.assertEqual((body["title_name"], body["rating"], body["author"]["id"]), ("The Matrix", 5, self.user_a))

        duplicate = self.publish(self.user_a, rating=3)
        self.assertEqual(duplicate.status_code, 409)

        updated = self.client.patch(f"/api/posts/{body['id']}", headers=self.headers(self.user_a),
                                    json={"rating": 4, "review": "Second watch."})
        self.assertEqual((updated.status_code, updated.json()["rating"]), (200, 4))

        self.assertEqual(self.client.delete(f"/api/posts/{body['id']}",
                                            headers=self.headers(self.user_b)).status_code, 404)
        self.assertEqual(self.client.delete(f"/api/posts/{body['id']}",
                                            headers=self.headers(self.user_a)).status_code, 204)

    def test_spoiler_flag_is_saved_edited_and_requires_review_text(self):
        created = self.publish(self.user_a, review="Neo is the One.", spoiler=True)
        self.assertEqual(created.status_code, 201)
        body = created.json()
        self.assertTrue(body["spoiler"])
        feed = self.client.get(f"/api/titles/movie/603/posts", headers=self.headers(self.user_b)).json()
        self.assertTrue(feed["items"][0]["spoiler"])

        cleared = self.client.patch(f"/api/posts/{body['id']}", headers=self.headers(self.user_a),
                                    json={"rating": 5, "review": "Neo is the One.", "spoiler": False})
        self.assertFalse(cleared.json()["spoiler"])
        rating_only = self.client.patch(f"/api/posts/{body['id']}", headers=self.headers(self.user_a),
                                        json={"rating": 5, "review": "   ", "spoiler": True})
        self.assertEqual(rating_only.status_code, 200)
        self.assertFalse(rating_only.json()["spoiler"], "a post without review text cannot hide anything")

        self.assertFalse(self.publish(self.user_b).json()["spoiler"], "posts default to no spoiler")
        self.assertEqual(self.publish(self.user_b, spoiler="yes").status_code, 422)

    def test_edit_without_spoiler_flag_preserves_it_until_review_is_removed(self):
        created = self.publish(self.user_a, spoiler=True)
        self.assertEqual(created.status_code, 201)
        post_url = f"/api/posts/{created.json()['id']}"
        headers = self.headers(self.user_a)

        edited = self.client.patch(post_url, headers=headers,
                                   json={"rating": 4.5, "review": "Still great."})
        self.assertEqual(edited.status_code, 200)
        self.assertTrue(edited.json()["spoiler"])

        rating_only = self.client.patch(post_url, headers=headers,
                                         json={"rating": 4.5, "review": "   "})
        self.assertEqual(rating_only.status_code, 200)
        self.assertIsNone(rating_only.json()["review"])
        self.assertFalse(rating_only.json()["spoiler"])
        self.assertFalse(self.store.posts[created.json()["id"]]["spoiler"])

    def test_half_star_and_review_length(self):
        response = self.publish(self.user_a, rating=4.5, review="x" * 2000)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["rating"], 4.5)
        self.assertEqual(self.publish(self.user_b, rating=0.5, review="x" * 2001).status_code, 422)

    def test_rating_bounds_and_unverified_title(self):
        for rating in (0, 6, 1.2, "five"):
            self.assertEqual(self.publish(self.user_a, rating=rating).status_code, 422)
        with patch("app.social.tmdb_get", side_effect=APIError(404, "title_not_found", "missing")):
            response = self.client.post("/api/titles/movie/999/posts", headers=self.headers(self.user_a),
                                        json={"rating": 5})
        self.assertEqual(response.status_code, 404)

    def test_feed_scopes_and_follows(self):
        self.publish(self.user_a)
        self.publish(self.user_b, rating=4)
        public = self.client.get("/api/feed?scope=public", headers=self.headers(self.user_b)).json()["items"]
        self.assertEqual(len(public), 2)
        following = self.client.get("/api/feed?scope=following", headers=self.headers(self.user_b)).json()["items"]
        self.assertEqual([item["author"]["id"] for item in following], [self.user_b])

        self.assertEqual(self.client.put(f"/api/profiles/{self.user_a}/follow",
                                         headers=self.headers(self.user_b)).status_code, 204)
        after = self.client.get("/api/feed?scope=following", headers=self.headers(self.user_b)).json()["items"]
        self.assertEqual(len(after), 2)
        self.assertEqual(self.client.put(f"/api/profiles/{self.user_b}/follow",
                                         headers=self.headers(self.user_b)).status_code, 422)
        self.assertEqual(self.client.delete(f"/api/profiles/{self.user_a}/follow",
                                            headers=self.headers(self.user_b)).status_code, 204)
        self.assertEqual(self.client.get("/api/feed?scope=following",
                                         headers=self.headers(self.user_b)).json()["items"][0]["author"]["id"], self.user_b)

    def test_profile_search_matches_names_and_handles(self):
        self.assertEqual(self.client.get("/api/profiles?q=grace").status_code, 401)
        response = self.client.get("/api/profiles?q=%20%40Grace%20%20&limit=10", headers=self.headers(self.user_a))
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [self.user_b])
        self.assertEqual(self.store.searches, [(self.user_a, "Grace", 10)])
        by_handle = self.client.get("/api/profiles?q=ada.111", headers=self.headers(self.user_b)).json()["items"]
        self.assertEqual([item["id"] for item in by_handle], [self.user_a])
        self.assertEqual(self.client.get("/api/profiles?q=nobody", headers=self.headers(self.user_a)).json(), {"items": []})

    def test_blank_profile_search_returns_suggestions(self):
        response = self.client.get("/api/profiles?q=%20%40%20", headers=self.headers(self.user_a))
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [self.user_b])
        self.assertEqual(self.store.searches, [])
        too_long = self.client.get("/api/profiles?q=" + "a" * 101, headers=self.headers(self.user_a))
        self.assertEqual(too_long.status_code, 422)

    def test_profile_update_validation(self):
        self.assertEqual(self.client.patch("/api/me/profile", headers=self.headers(self.user_a),
                                           json={"display_name": "  ", "handle": "ada.ok"}).status_code, 422)
        self.assertEqual(self.client.patch("/api/me/profile", headers=self.headers(self.user_a),
                                           json={"display_name": "Ada", "handle": "Not A Handle"}).status_code, 422)
        updated = self.client.patch("/api/me/profile", headers=self.headers(self.user_a),
                                    json={"display_name": "Ada L.", "handle": "ada.l", "bio": "Watches films."})
        self.assertEqual((updated.status_code, updated.json()["handle"]), (200, "ada.l"))
        own = self.client.get("/api/me/profile", headers=self.headers(self.user_a))
        self.assertEqual(own.json()["display_name"], "Ada L.")
        self.assertEqual(own.headers["cache-control"], "private, no-store")

    def test_title_posts_and_profile_posts(self):
        self.publish(self.user_a)
        title_posts = self.client.get("/api/titles/movie/603/posts", headers=self.headers(self.user_b))
        self.assertEqual(len(title_posts.json()["items"]), 1)
        profile_posts = self.client.get(f"/api/profiles/{self.user_a}/posts", headers=self.headers(self.user_b))
        self.assertEqual(len(profile_posts.json()["items"]), 1)

    def test_each_episode_has_an_independent_review_and_rating(self):
        title_url = "/api/titles/tv/1396"
        season_url = f"{title_url}/seasons/0/episodes"
        headers = self.headers(self.user_a)
        catalog = {
            "/tv/1396": {"id": 1396, "name": "Show"},
            "/tv/1396/season/0": {"season_number": 0, "episodes": [
                {"episode_number": 1, "name": "First special"}, {"episode_number": 2},
            ]},
        }
        with patch("app.social.tmdb_get", side_effect=catalog.__getitem__):
            show = self.client.post(f"{title_url}/posts", headers=headers, json={"rating": 5})
            first = self.client.post(f"{season_url}/1/posts", headers=headers,
                                     json={"rating": 2.5, "review": " A twist. ", "spoiler": True})
            second = self.client.post(f"{season_url}/2/posts", headers=headers, json={"rating": 4})
            self.assertEqual([show.status_code, first.status_code, second.status_code], [201, 201, 201])
            self.assertEqual(self.client.post(f"{season_url}/1/posts", headers=headers,
                                              json={"rating": 3}).status_code, 409)
            self.assertEqual(self.client.post(f"{season_url}/3/posts", headers=headers,
                                              json={"rating": 3}).status_code, 404)

        self.assertEqual(first.json()["episode"], {"season_number": 0, "episode_number": 1, "name": "First special"})
        self.assertEqual(first.json()["review"], "A twist.")
        self.assertTrue(first.json()["spoiler"])
        other = self.headers(self.user_b)
        self.store.follow(self.user_b, self.user_a)
        for url, expected in ((f"{title_url}/posts", show), (f"{season_url}/1/posts", first),
                              (f"{season_url}/2/posts", second)):
            page = self.client.get(url, headers=other).json()
            self.assertEqual([item["id"] for item in page["items"]], [expected.json()["id"]])
            self.assertEqual(page["following"], {"count": 1, "average": expected.json()["rating"]})
        post_url = f"/api/posts/{first.json()['id']}"
        self.assertEqual(self.client.patch(post_url, headers=other, json={"rating": 3}).status_code, 404)
        edit = self.client.patch(post_url, headers=headers, json={"rating": 3})
        self.assertEqual(edit.json()["episode"], first.json()["episode"])
        self.assertEqual(self.client.delete(post_url, headers=headers).status_code, 204)
        self.assertEqual(self.client.get(f"{season_url}/1/posts", headers=other).json()["items"], [])


if __name__ == "__main__":
    unittest.main()
