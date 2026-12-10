"""Opt-in HTTP/Auth/PostgreSQL integration checks against an isolated local stack.

Run from backend with ODIN_LOCAL_STACK_DIR pointing to a Supabase workdir whose
project_id starts with odin- and ends with -qa. Never targets a hosted database.
Only public TMDB responses are fixtures; Auth, ownership, SQL, and RLS are real.
"""

import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
from html.parser import HTMLParser
from io import BytesIO
import os
from pathlib import Path
import secrets
import time
import tomllib
import unittest
from unittest.mock import patch
from uuid import uuid4
from urllib.parse import parse_qs, urlsplit

import httpx
import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from fastapi.testclient import TestClient
from PIL import Image

from app.db import close_pools, get_pool, user_connection
from app.main import app
from app.settings import Settings, get_settings
from scripts.seed_demo import local_settings


class EmailLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []

    def handle_starttag(self, tag, attributes):
        if tag == "a":
            self.links.extend(value for name, value in attributes if name == "href" and value)


def catalog_fixture(path, *_args, **_kwargs):
    if path == "/tv/1396/season/1":
        return {"season_number": 1, "episodes": [{"episode_number": 1}, {"episode_number": 2}]}
    if path in {"/movie/603", "/tv/1396"}:
        return {"id": int(path.rsplit("/", 1)[1]), "title": "The Matrix", "name": "Breaking Bad",
                "release_date": "1999-03-31", "first_air_date": "2008-01-20", "poster_path": None}
    raise AssertionError("Unexpected catalog request in local integration fixture.")


@unittest.skipUnless(os.environ.get("ODIN_LOCAL_STACK_DIR"), "set ODIN_LOCAL_STACK_DIR for isolated local integration")
class LocalStackTest(unittest.TestCase):
    def setUp(self):
        workdir = Path(os.environ["ODIN_LOCAL_STACK_DIR"]).resolve()
        with (workdir / "supabase/config.toml").open("rb") as stream:
            config = tomllib.load(stream)
            project = config["project_id"]
        if not project.startswith("odin-") or not project.endswith("-qa"):
            raise ValueError("Integration checks require a separately named odin-*-qa local stack.")
        # local_settings additionally checks both Auth and database loopback hosts.
        self.local = local_settings(workdir)
        self.key = self.local.get("PUBLISHABLE_KEY") or self.local["ANON_KEY"]
        self.secret = self.local.get("SECRET_KEY") or self.local["SERVICE_ROLE_KEY"]
        self.admin_headers = {"apikey": self.secret}
        if self.secret.startswith("eyJ"):
            self.admin_headers["Authorization"] = f"Bearer {self.secret}"
        self.auth = httpx.Client(base_url=self.local["API_URL"].rstrip("/") + "/auth/v1/",
                                 timeout=15, trust_env=False, follow_redirects=False)
        self.addCleanup(self.auth.close)
        self.mail = httpx.Client(base_url=f"http://127.0.0.1:{config['inbucket']['port']}",
                                 timeout=10, trust_env=False)
        self.addCleanup(self.mail.close)

        self.role = "odin_qa_" + uuid4().hex
        password = secrets.token_urlsafe(32)
        with psycopg.connect(self.local["DB_URL"], connect_timeout=5) as connection:
            connection.execute(sql.SQL("create role {} login noinherit nosuperuser nobypassrls "
                                       "nocreatedb nocreaterole noreplication password {}").format(
                sql.Identifier(self.role), sql.Literal(password)))
            connection.execute(sql.SQL("grant odin_api to {}").format(sql.Identifier(self.role)))
        self.addCleanup(self.drop_runtime_role)
        parameters = conninfo_to_dict(self.local["DB_URL"])
        parameters.update(user=self.role, password=password)
        self.runtime_url = make_conninfo(**parameters)
        settings = Settings(self.local["API_URL"].rstrip("/"), self.local.get("JWT_SECRET", ""),
                            self.runtime_url, ())
        app.dependency_overrides[get_settings] = lambda: settings
        self.addCleanup(app.dependency_overrides.clear)
        environment = patch.dict(os.environ, {"SUPABASE_PUBLISHABLE_KEY": self.key,
                                              "SUPABASE_SECRET_KEY": self.secret, "SENTRY_DSN": ""})
        environment.start()
        self.addCleanup(environment.stop)
        self.client = TestClient(app, client=("local-integration", 50000))
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)

    def drop_runtime_role(self):
        close_pools()
        with psycopg.connect(self.local["DB_URL"], connect_timeout=5) as connection:
            connection.execute(sql.SQL("drop role {}").format(sql.Identifier(self.role)))

    def test_readiness_reopens_the_real_database_pool_after_shutdown(self):
        settings = app.dependency_overrides[get_settings]()
        with (
            patch("app.main.get_settings", return_value=settings),
            patch("app.main._ready_until", 0),
            patch("app.main._ready_result", (False, "starting")),
            patch("app.main.monotonic", side_effect=[10, 10, 13, 13]),
        ):
            initial = self.client.get("/ready")
            self.assertEqual(initial.status_code, 200)
            self.assertEqual(initial.json(), {"status": "ok"})
            initial_pool = get_pool(self.runtime_url)

            close_pools()
            self.assertTrue(initial_pool.closed)
            self.assertEqual(self.client.get("/health").status_code, 200)

            recovered = self.client.get("/ready")
            self.assertEqual(recovered.status_code, 200)
            self.assertEqual(recovered.json(), {"status": "ok"})
            self.assertIsNot(get_pool(self.runtime_url), initial_pool)

    def delete_fixture_user(self, user_id):
        response = self.auth.delete(f"admin/users/{user_id}", headers=self.admin_headers)
        self.assertIn(response.status_code, (200, 204, 404), "Local fixture account cleanup failed.")

    def viewer(self, visibility):
        suffix = uuid4().hex[:16]
        login = {"email": f"odin-qa-{suffix}@example.com", "password": secrets.token_urlsafe(24)}
        response = self.auth.post("admin/users", headers=self.admin_headers,
                                  json={**login, "email_confirm": True})
        self.assertEqual(response.status_code, 200, "Local fixture account creation failed.")
        user_id = response.json()["id"]
        self.addCleanup(self.delete_fixture_user, user_id)
        headers = self.sign_in(login)
        self.assertEqual(self.client.get("/api/me/setup", headers=headers).json(), {"setup_complete": False})
        self.assertEqual(self.client.get("/api/feed", headers=headers).status_code, 403)
        response = self.client.put("/api/me/setup", headers=headers, json={
            "username": "qa_" + suffix, "visibility": visibility,
            "favorite_genres": ["Drama"], "streaming_services": [],
        })
        self.assertEqual(response.status_code, 200, "Local profile setup failed.")
        return user_id, login, headers

    def sign_in(self, login):
        response = self.auth.post("token", params={"grant_type": "password"},
                                  headers={"apikey": self.key}, json=login)
        self.assertEqual(response.status_code, 200, "Local password sign-in failed.")
        return {"Authorization": "Bearer " + response.json()["access_token"]}

    def confirmation_link(self, email, kind):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            response = self.mail.get("/api/v1/messages")
            self.assertEqual(response.status_code, 200, "Local mailbox lookup failed.")
            for summary in response.json()["messages"]:
                if not any(recipient.get("Address") == email for recipient in summary["To"]):
                    continue
                message = self.mail.get(f"/api/v1/message/{summary['ID']}")
                self.assertEqual(message.status_code, 200)
                parser = EmailLinks()
                parser.feed(message.json()["HTML"])
                for link in parser.links:
                    parsed = urlsplit(link)
                    if (parsed.netloc == urlsplit(self.local["API_URL"]).netloc
                            and parsed.path == "/auth/v1/verify"
                            and parse_qs(parsed.query).get("type") == [kind]):
                        return link
            time.sleep(0.1)
        self.fail("Expected local Auth email was not captured within ten seconds.")

    @staticmethod
    def pkce():
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        return verifier, {"code_challenge": challenge, "code_challenge_method": "s256"}

    def exchange_email(self, link, verifier):
        verified = self.auth.get(link)
        self.assertEqual(verified.status_code, 303, "Local email confirmation did not redirect.")
        redirect = urlsplit(verified.headers.get("location", ""))
        self.assertEqual(redirect.netloc, "127.0.0.1:5173", "Unexpected confirmation redirect origin.")
        code = parse_qs(redirect.query).get("code", [None])[0]
        self.assertIsNotNone(code, "Email confirmation did not provide an authorization code.")
        response = self.auth.post("token", params={"grant_type": "pkce"}, headers={"apikey": self.key},
                                  json={"auth_code": code, "code_verifier": verifier})
        self.assertEqual(response.status_code, 200, "Local PKCE exchange failed.")
        return response.json(), code

    def test_signup_confirmation_and_password_recovery_with_real_local_email(self):
        login = {"email": f"odin-qa-{uuid4().hex}@example.com", "password": secrets.token_urlsafe(24)}
        verifier, challenge = self.pkce()
        signup = self.auth.post("signup", headers={"apikey": self.key},
                                params={"redirect_to": "http://127.0.0.1:5173/"}, json={**login, **challenge})
        self.assertEqual(signup.status_code, 200, "Local signup failed.")
        user_id = signup.json()["id"]
        self.addCleanup(self.delete_fixture_user, user_id)
        before_confirmation = self.auth.post("token", params={"grant_type": "password"},
                                             headers={"apikey": self.key}, json=login)
        self.assertEqual(before_confirmation.status_code, 400)
        self.assertEqual(before_confirmation.json()["error_code"], "email_not_confirmed")
        link = self.confirmation_link(login["email"], "signup")
        session, code = self.exchange_email(link, verifier)
        self.assertEqual(session["user"]["id"], user_id)
        replay = self.auth.post("token", params={"grant_type": "pkce"}, headers={"apikey": self.key},
                                json={"auth_code": code, "code_verifier": verifier})
        self.assertIn(replay.status_code, (400, 404))
        self.assertNotIn("access_token", replay.json())
        self.sign_in(login)

        verifier, challenge = self.pkce()
        recovery = self.auth.post("recover", headers={"apikey": self.key},
                                  params={"redirect_to": "http://127.0.0.1:5173/"},
                                  json={"email": login["email"], **challenge})
        self.assertEqual(recovery.status_code, 200, "Local password recovery request failed.")
        link = self.confirmation_link(login["email"], "recovery")
        recovered, _ = self.exchange_email(link, verifier)
        password = secrets.token_urlsafe(24)
        changed = self.auth.put("user", headers={"apikey": self.key,
                                                 "Authorization": "Bearer " + recovered["access_token"]},
                                 json={"password": password})
        self.assertEqual(changed.status_code, 200, "Local recovered password update failed.")
        old_password = self.auth.post("token", params={"grant_type": "password"},
                                      headers={"apikey": self.key}, json=login)
        self.assertEqual(old_password.status_code, 400)
        self.sign_in({**login, "password": password})
        invalid = self.auth.get("verify", params={"token": "invalid", "type": "recovery",
                                                  "redirect_to": "http://127.0.0.1:5173/"})
        self.assertEqual(invalid.status_code, 303)
        self.assertIn("error", parse_qs(urlsplit(invalid.headers["location"]).fragment))

    def test_concurrent_writes_and_pooled_user_context_remain_isolated(self):
        first, _, first_headers = self.viewer("private")
        second, _, second_headers = self.viewer("private")
        viewers = [(first, first_headers), (second, second_headers)] * 4

        def save(viewer):
            user_id, headers = viewer
            response = self.client.post("/api/me/saved-titles", headers=headers,
                                        json={"media_type": "movie", "tmdb_id": 603, "status": "watchlist"})
            return user_id, response.status_code

        with patch("app.library.tmdb_get", side_effect=catalog_fixture), ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(save, viewers))
            self.assertEqual(sorted(status for _, status in results), [201, 201] + [409] * 6)
            self.assertEqual(sorted(user for user, status in results if status == 201), sorted([first, second]))

            def read_without_owner_filter(viewer):
                user_id, _ = viewer
                with user_connection(self.runtime_url, user_id) as connection:
                    # Keep several transactions open together to exercise separate pool slots.
                    connection.execute("select pg_sleep(0.02)")
                    rows = connection.execute("select user_id from public.saved_titles").fetchall()
                    return user_id, [str(row[0]) for row in rows]

            for user_id, owners in pool.map(read_without_owner_filter, viewers):
                self.assertEqual(owners, [user_id])

        with get_pool(self.runtime_url).connection() as connection:
            role, owner = connection.execute(
                "select current_user, current_setting('app.user_id', true)").fetchone()
            self.assertEqual(role, self.role)
            self.assertIn(owner, (None, ""))

    def test_everyone_reports_whether_the_author_has_a_profile_picture(self):
        author_id, _, author = self.viewer("public")
        _, _, reader = self.viewer("public")
        with patch("app.social.tmdb_get", side_effect=catalog_fixture):
            post = self.client.post("/api/titles/movie/603/posts", headers=author, json={"rating": 4})
        self.assertEqual(post.status_code, 201, post.text)
        post_id = post.json()["id"]

        def everyone_author():
            feed = self.client.get("/api/feed?scope=public", headers=reader)
            self.assertEqual(feed.status_code, 200, feed.text)
            return next(item["author"] for item in feed.json()["items"] if item["id"] == post_id)

        self.assertIs(everyone_author()["has_picture"], False)
        image = BytesIO()
        Image.new("RGB", (16, 16), "red").save(image, format="JPEG")
        jpeg = base64.b64encode(image.getvalue()).decode("ascii")
        upload = self.client.put("/api/me/profile/picture", headers=author, json={"jpeg": jpeg})
        self.assertEqual(upload.status_code, 204, upload.text)
        self.assertIs(everyone_author()["has_picture"], True)
        picture = self.client.get(f"/api/profiles/{author_id}/picture", headers=reader)
        self.assertEqual(picture.status_code, 200, picture.text)

    def test_everyone_upvote_can_be_added_and_removed(self):
        _, _, author = self.viewer("public")
        _, _, voter = self.viewer("public")
        with patch("app.social.tmdb_get", side_effect=catalog_fixture):
            post = self.client.post("/api/titles/movie/603/posts", headers=author,
                                    json={"rating": 4, "review": "Upvote integration review."})
        self.assertEqual(post.status_code, 201, post.text)
        post_id = post.json()["id"]
        vote_url = f"/api/posts/{post_id}/upvote"
        for method, expected in (
            ("PUT", {"upvote_count": 1, "viewer_upvoted": True}),
            ("DELETE", {"upvote_count": 0, "viewer_upvoted": False}),
            ("DELETE", {"upvote_count": 0, "viewer_upvoted": False}),
        ):
            response = self.client.request(method, vote_url, headers=voter)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json(), expected)
            feed = self.client.get("/api/feed?scope=public", headers=author)
            self.assertEqual(feed.status_code, 200, feed.text)
            item = next(item for item in feed.json()["items"] if item["id"] == post_id)
            self.assertEqual(item["upvote_count"], expected["upvote_count"])
            self.assertFalse(item["viewer_upvoted"])

    def test_episode_marks_persist_with_the_automatic_status(self):
        _, _, headers = self.viewer("private")
        metadata = {"id": 1396, "status": "Ended", "seasons": [
            {"season_number": 0, "episode_count": 1}, {"season_number": 1, "episode_count": 2},
        ]}

        def catalog(path, *_args, **_kwargs):
            return metadata if path == "/tv/1396" else catalog_fixture(path)

        with patch("app.library.tmdb_get", side_effect=catalog):
            saved = self.client.post("/api/me/saved-titles", headers=headers,
                                     json={"media_type": "tv", "tmdb_id": 1396, "status": "watchlist"})
            self.assertEqual(saved.status_code, 201)
            entry = f"/api/me/saved-titles/{saved.json()['id']}"
            self.assertEqual(self.client.put(entry + "/seasons/1/episodes/1", headers=headers).status_code, 204)
            watching = self.client.get("/api/me/saved-titles?status=watching", headers=headers).json()["items"]
            self.assertEqual([item["id"] for item in watching], [saved.json()["id"]])
            self.assertEqual(self.client.put(entry + "/seasons/1/episodes", headers=headers).status_code, 204)
            completed = self.client.get("/api/me/saved-titles?status=completed", headers=headers).json()["items"]
            self.assertEqual([item["id"] for item in completed], [saved.json()["id"]])
            progress = self.client.get(entry + "/episodes", headers=headers).json()
            self.assertEqual(progress["last_watched"], {"season_number": 1, "episode_number": 2})
            self.assertEqual(len(progress["items"]), 2)

    def test_reading_a_message_leaves_unloaded_messages_unread(self):
        sender, _, sending = self.viewer("public")
        reader, _, reading = self.viewer("public")
        self.assertEqual(self.client.put(f"/api/profiles/{reader}/follow", headers=sending).status_code, 204)
        self.assertEqual(self.client.put(f"/api/profiles/{sender}/follow", headers=reading).status_code, 204)

        send = f"/api/me/conversations/{reader}/messages"
        thread = f"/api/me/conversations/{sender}"
        self.assertEqual(self.client.post(send, headers=sending, json={"body": "Earlier"}).status_code, 201)
        self.assertEqual(self.client.post(send, headers=sending, json={"body": "Delivered"}).status_code, 201)
        delivered = self.client.get(thread + "/messages?limit=1", headers=reading).json()["items"][0]
        self.assertEqual(delivered["body"], "Delivered")
        self.assertEqual(self.client.post(send, headers=sending, json={"body": "Newer"}).status_code, 201)
        payload = {"message_ids": [delivered["id"]]}
        for _ in range(2):
            self.assertEqual(self.client.post(thread + "/read", headers=reading, json=payload).status_code, 204)
        self.assertEqual(self.client.get("/api/me/messages/unread", headers=reading).json(), {"count": 2})
        history = self.client.get(thread + "/messages", headers=reading).json()["items"]
        self.assertEqual([message["body"] for message in history if message["read_at"]], ["Delivered"])

    def test_persistence_privacy_shares_and_deletion_with_real_rls(self):
        owner, login, own = self.viewer("private")
        viewer, _, other = self.viewer("public")
        movie = {"media_type": "movie", "tmdb_id": 603, "status": "watchlist"}
        with (patch("app.library.tmdb_get", side_effect=catalog_fixture),
              patch("app.social.tmdb_get", side_effect=catalog_fixture),
              patch("app.title_shares.tmdb_get", side_effect=catalog_fixture)):
            saved = self.client.post("/api/me/saved-titles", headers=own, json=movie)
            self.assertEqual(saved.status_code, 201)
            entry_id = saved.json()["id"]
            self.assertEqual(self.client.post("/api/me/saved-titles", headers=own, json=movie).status_code, 409)
            self.assertEqual(self.client.post("/api/me/saved-titles", headers=other, json=movie).status_code, 201)
            self.assertEqual(self.client.patch(f"/api/me/saved-titles/{entry_id}", headers=other,
                                               json={"status": "watched"}).status_code, 404)
            # This query deliberately omits a WHERE clause: RLS must scope it.
            with user_connection(self.runtime_url, owner) as connection:
                rows = connection.execute("select user_id from public.saved_titles").fetchall()
                self.assertEqual([str(row[0]) for row in rows], [owner])
                role = connection.execute("select current_user").fetchone()[0]
                self.assertEqual(role, "odin_api")

            refreshed = self.sign_in(login)
            entries = self.client.get("/api/me/saved-titles", headers=refreshed).json()["items"]
            self.assertEqual(entries[0]["id"], entry_id)
            show = self.client.post("/api/me/saved-titles", headers=own,
                                    json={"media_type": "tv", "tmdb_id": 1396, "status": "watching"})
            self.assertEqual(show.status_code, 201)
            show_id = show.json()["id"]
            episodes = f"/api/me/saved-titles/{show_id}/seasons/1/episodes"
            self.assertEqual(self.client.put(episodes, headers=own).status_code, 204)
            marks = self.client.get(f"/api/me/saved-titles/{show_id}/episodes", headers=own).json()
            self.assertEqual(marks["last_watched"], {"season_number": 1, "episode_number": 2})
            self.assertEqual(self.client.delete(episodes + "/2", headers=own).status_code, 204)

            post = self.client.post("/api/titles/movie/603/posts", headers=own,
                                    json={"rating": 4.5, "review": "Local integration review."})
            self.assertEqual(post.status_code, 201)
            post_id = post.json()["id"]
            self.assertIsInstance(post.json()["rating"], (int, float))

            with (
                patch("app.viewing_stats.cached_tmdb_response", return_value=None),
                patch("app.viewing_stats.tmdb_get", return_value={"episode_run_time": [45]}) as metadata,
            ):
                owner_stats = self.client.get("/api/me/stats", headers=own)
                other_stats = self.client.get("/api/me/stats", headers=other)

            self.assertEqual(owner_stats.status_code, 200)
            self.assertEqual(owner_stats.json()["titles"], 1)
            self.assertEqual(owner_stats.json()["catalog"]["minutes"], 45)
            self.assertEqual(owner_stats.json()["ratings"], [{"stars": 4.5, "count": 1}])
            self.assertEqual(other_stats.status_code, 200)
            self.assertEqual(other_stats.json()["titles"], 0)
            self.assertEqual(other_stats.json()["ratings"], [])
            metadata.assert_called_once()
            self.assertEqual(metadata.call_args.args[0], "/tv/1396")

            profile_posts = f"/api/profiles/{owner}/posts"
            self.assertEqual(self.client.get(profile_posts, headers=other).status_code, 403)
            self.assertEqual(self.client.put(f"/api/profiles/{owner}/follow", headers=other).status_code, 204)
            self.assertEqual(self.client.get(profile_posts, headers=other).status_code, 403)
            self.assertEqual(self.client.post(f"/api/me/follow-requests/{viewer}/approve", headers=own).status_code, 204)
            visible = self.client.get(profile_posts, headers=other)
            self.assertEqual(visible.status_code, 200)
            self.assertEqual(visible.json()["items"][0]["id"], post_id)
            self.assertEqual(self.client.delete(f"/api/posts/{post_id}", headers=other).status_code, 404)
            self.assertEqual(self.client.put(f"/api/posts/{post_id}/report", headers=other).status_code, 204)
            public = self.client.get("/api/feed?scope=public", headers=other).json()["items"]
            self.assertNotIn(post_id, [item["id"] for item in public])

            self.assertEqual(self.client.put(f"/api/profiles/{viewer}/follow", headers=own).status_code, 204)
            shared = self.client.post("/api/titles/movie/603/shares", headers=own,
                                      json={"recipient_ids": [viewer], "note": "Local QA"})
            self.assertEqual(shared.status_code, 201)
            inbox = self.client.get("/api/me/shares", headers=other).json()["items"]
            self.assertEqual(len(inbox), 1)
            share_id = inbox[0]["id"]
            self.assertEqual(self.client.post(f"/api/me/shares/{share_id}/seen", headers=own).status_code, 404)
            self.assertEqual(self.client.post(f"/api/me/shares/{share_id}/seen", headers=other).status_code, 204)

            control = f"/api/me/profile-safety/{owner}"
            self.assertEqual(self.client.put(control + "/mute", headers=other).status_code, 204)
            following = self.client.get("/api/feed?scope=following", headers=other).json()["items"]
            self.assertNotIn(post_id, [item["id"] for item in following])
            self.assertEqual(self.client.delete(control + "/mute", headers=other).status_code, 204)
            self.assertEqual(self.client.put(control + "/block", headers=other).status_code, 204)
            self.assertEqual(self.client.get(f"/api/profiles/{owner}", headers=other).status_code, 404)
            self.assertEqual(self.client.get("/api/me/shares", headers=other).json()["items"], [])
            self.assertEqual(self.client.delete(control + "/block", headers=other).status_code, 204)
            self.assertEqual(self.client.get(profile_posts, headers=other).status_code, 403)

            self.assertEqual(self.client.request("DELETE", "/api/me", headers=own,
                                                 json={"password": "incorrect"}).status_code, 401)
            deleted = self.client.request("DELETE", "/api/me", headers=own, json={"password": login["password"]})
            self.assertEqual(deleted.status_code, 204)
            with psycopg.connect(self.local["DB_URL"], connect_timeout=5) as connection:
                for table in ("profiles", "saved_titles", "watched_episodes", "posts", "user_preferences"):
                    count = connection.execute(sql.SQL("select count(*) from public.{} where user_id = %s").format(
                        sql.Identifier(table)), (owner,)).fetchone()[0]
                    self.assertEqual(count, 0, f"Account deletion left rows in {table}.")
                for table in ("title_shares", "title_share_recipient_windows"):
                    count = connection.execute(sql.SQL(
                        "select count(*) from public.{} where sender_id = %s or recipient_id = %s").format(
                            sql.Identifier(table)), (owner, owner)).fetchone()[0]
                    self.assertEqual(count, 0, f"Account deletion left rows in {table}.")
                reports = connection.execute("select count(*) from public.post_reports where post_id = %s",
                                             (post_id,)).fetchone()[0]
                self.assertEqual(reports, 0)
            self.assertEqual(self.client.get("/api/me/saved-titles", headers=other).status_code, 200)
            # Local JWT verification alone does not revoke an already-issued token.
            self.assertEqual(self.client.get("/api/me/setup", headers=own).json(), {"setup_complete": False})
            self.assertEqual(self.client.get("/api/feed", headers=own).status_code, 403)


if __name__ == "__main__":
    unittest.main()
