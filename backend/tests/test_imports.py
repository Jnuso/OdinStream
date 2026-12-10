import time
import unittest
from concurrent.futures import Future
from threading import BoundedSemaphore
from unittest.mock import Mock, patch
from uuid import uuid4

import jwt
from fastapi.testclient import TestClient

from app.errors import APIError
from app.imports import MatchRow, match_movie, run_lookups
from app.library import PostgresLibraryStore, library_store
from app.main import app
from app.security_middleware import select_rate_limit_rule
from app.settings import Settings, get_settings


def movie(tmdb_id, title, year, **fields):
    return {"id": tmdb_id, "title": title, "release_date": f"{year}-01-01", **fields}


class MovieMatchingTest(unittest.TestCase):
    def match(self, name, year, *pages):
        with patch("app.imports.tmdb_get", side_effect=pages) as tmdb:
            result = match_movie(MatchRow(name=name, year=year, status="watched"))
        return result, tmdb.call_args_list

    def test_accent_and_off_by_one_match_against_original_title(self):
        result, calls = self.match("Amélie", 2000, {"results": [movie(194, "The Fabulous Destiny", 2001,
                                    original_title="Amelie")], "total_pages": 1})
        self.assertEqual(result.state, "matched")
        self.assertEqual(result.candidates[0].tmdb_id, 194)
        self.assertEqual(calls[0].args[:2], ("/search/movie", {"query": "Amélie", "year": 2000, "include_adult": "false"}))

    def test_fallback_requires_one_exact_title(self):
        empty = {"results": [], "total_pages": 0}
        unique = {"results": [movie(11, "The Gift", 2000), movie(12, "A Gift", 2015)], "total_pages": 1}
        result, calls = self.match("The Gift", 2001, empty, unique)
        self.assertEqual(result.state, "matched")
        self.assertNotIn("year", calls[1].args[1])

        remakes = {"results": [movie(11, "The Gift", 2000), movie(221, "The Gift", 2015)], "total_pages": 1}
        result, _ = self.match("The Gift", 2001, empty, remakes)
        self.assertEqual(result.state, "review")
        self.assertEqual([candidate.tmdb_id for candidate in result.candidates], [11, 221])

        result, _ = self.match("The Gift", 2001, empty, {**unique, "total_pages": 2})
        self.assertEqual(result.state, "review")

    def test_review_fuzzy_or_ambiguous_and_marks_empty_as_not_found(self):
        result, _ = self.match("Same Title", 2002, {
            "results": [movie(5, "Same Title", 2001), movie(7, "Same Title", 2003)], "total_pages": 1,
        })
        self.assertEqual(result.state, "review")
        result, _ = self.match("The Book", 2002, {"results": [movie(7, "Book", 2002)], "total_pages": 1})
        self.assertEqual(result.state, "review")
        empty = {"results": [], "total_pages": 0}
        result, _ = self.match("Any Title", 2002, empty, empty)
        self.assertEqual(result.model_dump(), {"state": "not_found", "candidates": []})

    def test_same_title_and_year_matches_keep_distinct_preview_metadata(self):
        result, _ = self.match("Beast", 2022, {"results": [
            movie(5, "Beast", 2022, poster_path="/one.jpg", overview="A family on safari."),
            movie(7, "Beast", 2022, poster_path="/two.jpg", overview="A rescue inside a shopping mall."),
        ], "total_pages": 1})
        self.assertEqual(result.state, "review")
        self.assertEqual(
            [(item.tmdb_id, item.poster_path, item.overview, item.release_date) for item in result.candidates],
            [(5, "/one.jpg", "A family on safari.", "2022-01-01"),
             (7, "/two.jpg", "A rescue inside a shopping mall.", "2022-01-01")],
        )


class ImportLookupTest(unittest.TestCase):
    def test_lookup_results_follow_input_order_when_second_lookup_finishes_first(self):
        first, second = Future(), Future()
        executor = Mock()
        executor.submit.side_effect = [first, second]

        def finish_out_of_order(futures, **_options):
            self.assertEqual(futures, [first, second])
            second.set_result("second title")
            first.set_result("first title")
            return {second, first}, set()

        with (
            patch("app.imports.get_catalog_executor", return_value=executor),
            patch("app.imports.wait", side_effect=finish_out_of_order),
        ):
            self.assertEqual(run_lookups(str, [194, 221]), ["first title", "second title"])

        self.assertEqual([submission.args for submission in executor.submit.call_args_list], [(str, 194), (str, 221)])

    def test_executor_shutdown_cancels_partial_batch_and_allows_retry(self):
        queued = Future()
        stopped_executor = Mock()
        stopped_executor.submit.side_effect = [queued, RuntimeError("executor shut down")]
        completed = Future()
        completed.set_result(194)
        new_executor = Mock()
        new_executor.submit.return_value = completed

        with (
            patch("app.imports._import_slots", BoundedSemaphore(1)),
            patch("app.imports.get_catalog_executor", side_effect=[stopped_executor, new_executor]),
        ):
            with self.assertRaises(APIError) as failure:
                run_lookups(int, ["194", "221"])
            self.assertEqual(failure.exception.status_code, 503)
            self.assertEqual(failure.exception.error, "catalog_unavailable")
            self.assertTrue(queued.cancelled())
            self.assertEqual(run_lookups(int, ["194"]), [194])

    def test_timeout_cancels_queued_lookup_and_releases_capacity_for_retry(self):
        queued = Future()
        completed = Future()
        completed.set_result(194)
        executor = Mock()
        executor.submit.side_effect = [queued, completed]

        with (
            patch("app.imports._import_slots", BoundedSemaphore(1)),
            patch("app.imports.get_catalog_executor", return_value=executor),
            patch("app.imports.wait", side_effect=[(set(), {queued}), ({completed}, set())]),
        ):
            with self.assertRaises(APIError) as failure:
                run_lookups(int, ["194"])
            self.assertEqual(failure.exception.status_code, 503)
            self.assertEqual(failure.exception.error, "catalog_unavailable")
            self.assertTrue(queued.cancelled())
            self.assertEqual(run_lookups(int, ["194"]), [194])


class ImportStore:
    def __init__(self):
        self.saved = {}

    def import_movies(self, owner, movies):
        before = len(self.saved)
        for tmdb_id, status in movies:
            self.saved.setdefault((owner, "movie", tmdb_id), status)
        return len(self.saved) - before


class ImportApiTest(unittest.TestCase):
    def setUp(self):
        self.secret = "a-test-secret-that-is-longer-than-32-bytes"
        self.settings = Settings("https://example.supabase.co", self.secret, "", ())
        self.store = ImportStore()
        self.user, self.other = str(uuid4()), str(uuid4())
        app.dependency_overrides[get_settings] = lambda: self.settings
        app.dependency_overrides[library_store] = lambda: self.store
        self.addCleanup(app.dependency_overrides.clear)
        self.client = TestClient(app, client=(self.id(), 50000))

    def headers(self, owner):
        token = jwt.encode({"sub": owner, "aud": "authenticated", "iss": self.settings.issuer,
                            "exp": int(time.time()) + 600, "role": "authenticated"}, self.secret, algorithm="HS256")
        return {"Authorization": f"Bearer {token}"}

    def test_requires_authentication_and_rejects_invalid_batches(self):
        for route, row in (("match", {"name": "Amélie", "year": 2001, "status": "watched"}),
                           ("commit", {"media_type": "movie", "tmdb_id": 194, "status": "watchlist"})):
            path = f"/api/me/import/{route}"
            self.assertEqual(self.client.post(path, json={"rows": [row]}).status_code, 401)
            for payload in ({"rows": [row] * 26}, {"rows": [dict(row, owner=self.other)]},
                            {"rows": [row], "owner": self.other}, {"rows": []}):
                self.assertEqual(self.client.post(path, json=payload, headers=self.headers(self.user)).status_code, 422)

        for field, value in (("name", " " * 4), ("name", "A" * 201), ("year", "2001"), ("year", 1869), ("status", "completed")):
            match = {"name": "Amélie", "year": 2001, "status": "watched", field: value}
            self.assertEqual(self.client.post("/api/me/import/match", json={"rows": [match]},
                                             headers=self.headers(self.user)).status_code, 422)

        for field, value in (("media_type", "tv"), ("status", "watching"), ("tmdb_id", True), ("tmdb_id", 0)):
            commit = {"media_type": "movie", "status": "watchlist", "tmdb_id": 194, field: value}
            self.assertEqual(self.client.post("/api/me/import/commit", json={"rows": [commit]},
                                             headers=self.headers(self.user)).status_code, 422)

    def test_saturated_import_returns_a_retryable_response_without_writing(self):
        slots = BoundedSemaphore(1)
        path = "/api/me/import/commit"
        headers = self.headers(self.user)
        payload = {"rows": [{"media_type": "movie", "tmdb_id": 194, "status": "watched"}]}

        with (
            patch("app.imports._import_slots", slots),
            patch("app.imports.tmdb_get", return_value={"id": 194}) as tmdb,
        ):
            with slots:
                busy = self.client.post(path, headers=headers, json=payload)
                self.assertEqual(busy.status_code, 503)
                self.assertEqual(busy.json()["error"], "import_busy")
                tmdb.assert_not_called()
                self.assertEqual(self.store.saved, {})

            retry = self.client.post(path, headers=headers, json=payload)
            self.assertEqual(retry.status_code, 200)
            self.assertEqual(retry.json(), {"inserted": 1, "skipped": 0, "unavailable": []})

    def test_retryable_tmdb_errors_are_propagated_from_both_routes(self):
        error = APIError(503, "catalog_unavailable", "Try again.")
        with patch("app.imports.tmdb_get", side_effect=error):
            match = self.client.post("/api/me/import/match", headers=self.headers(self.user),
                                     json={"rows": [{"name": "Amélie", "year": 2001, "status": "watched"}]})
            self.assertEqual(match.status_code, 503)
            self.assertEqual(match.json()["error"], "catalog_unavailable")

        def verify(path, **_):
            if path.endswith("/194"):
                return {"id": 194}
            raise error

        path = "/api/me/import/commit"
        headers = self.headers(self.user)
        payload = {"rows": [
            {"media_type": "movie", "tmdb_id": tmdb_id, "status": "watched"} for tmdb_id in [194, 221]
        ]}
        with patch("app.imports.tmdb_get", side_effect=verify):
            commit = self.client.post(path, headers=headers, json=payload)
        self.assertEqual(commit.status_code, 503)
        self.assertEqual(commit.json()["error"], "catalog_unavailable")
        self.assertEqual(self.store.saved, {})

        def recovered(path, **_):
            return {"id": int(path.removeprefix("/movie/"))}

        with patch("app.imports.tmdb_get", side_effect=recovered):
            retry = self.client.post(path, headers=headers, json=payload)
            replay = self.client.post(path, headers=headers, json=payload)

        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json(), {"inserted": 2, "skipped": 0, "unavailable": []})
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json(), {"inserted": 0, "skipped": 2, "unavailable": []})
        self.assertEqual(self.store.saved, {
            (self.user, "movie", 194): "watched",
            (self.user, "movie", 221): "watched",
        })

    def test_commit_deduplicates_preserves_status_and_keeps_owners_separate(self):
        rows = [
            {"media_type": "movie", "tmdb_id": tmdb_id, "status": status}
            for tmdb_id, status in [(194, "watchlist"), (194, "watched"), (221, "watched"), (448, "watched")]
        ]
        self.store.saved[(self.user, "movie", 221)] = "watchlist"
        self.store.saved[(self.user, "tv", 194)] = "watching"

        def verify(path, **_):
            tmdb_id = int(path.removeprefix("/movie/"))
            if tmdb_id == 448:
                raise APIError(404, "title_not_found", "Missing movie.")
            return {"id": tmdb_id}

        with patch("app.imports.tmdb_get", side_effect=verify) as tmdb:
            path = "/api/me/import/commit"
            first = self.client.post(path, json={"rows": rows}, headers=self.headers(self.user))
            self.assertEqual(first.status_code, 200)
            self.assertEqual(first.headers["cache-control"], "private, no-store")
            self.assertEqual(first.json(), {"inserted": 1, "skipped": 3, "unavailable": [448]})
            self.assertEqual(tmdb.call_count, 3)
            again = self.client.post(path, json={"rows": rows}, headers=self.headers(self.user))
            independent = self.client.post(path, json={"rows": rows[:1]}, headers=self.headers(self.other))

        self.assertEqual(again.json(), {"inserted": 0, "skipped": 4, "unavailable": [448]})
        self.assertEqual(independent.json()["inserted"], 1)
        self.assertEqual(self.store.saved[(self.user, "movie", 194)], "watched")
        self.assertEqual(self.store.saved[(self.user, "movie", 221)], "watchlist")
        self.assertEqual(self.store.saved[(self.user, "tv", 194)], "watching")

    def test_store_inserts_with_owner_and_conflict_ignore(self):
        store = PostgresLibraryStore("test")
        with patch.object(store, "run", return_value=[{"tmdb_id": 194}]) as run:
            self.assertEqual(store.import_movies(self.user, [(194, "watched"), (221, "watchlist")]), 1)
        owner, query, params = run.call_args.args
        self.assertEqual(owner, self.user)
        self.assertEqual(params, (self.user, [194, 221], ["watched", "watchlist"]))
        self.assertIn("on conflict (user_id, media_type, tmdb_id) do nothing", query)

    def test_import_has_a_dedicated_rate_limit(self):
        match = select_rate_limit_rule("POST", "/api/me/import/match")
        self.assertEqual(match, select_rate_limit_rule("POST", "/api/me/import/commit/"))
        self.assertEqual(match, select_rate_limit_rule("POST", "/api/me/import/tv"))
        self.assertEqual((match.name, match.limit, match.window_seconds), ("library_import", 30, 60))
        self.assertNotEqual(match, select_rate_limit_rule("GET", "/api/catalog/search"))

    def test_tv_import_verifies_episodes_before_writing_for_the_viewer(self):
        url = "/api/me/import/tv"
        rows = {"rows": [
            {"tmdb_id": 11, "season_number": 1, "episode_number": 2, "episode_tmdb_id": 92,
             "watched_at": "2024-01-01T00:00:00Z"},
            {"tmdb_id": 11, "season_number": 1, "episode_number": 3, "episode_tmdb_id": 10},
        ]}
        details = {"season_number": 1, "episodes": [{"id": 92, "episode_number": 2}, {"id": 93, "episode_number": 3}]}
        with (patch("app.imports.tmdb_get", return_value=details) as lookup,
              patch.object(self.store, "import_tv", create=True, return_value={"shows_added": 1, "episodes_added": 1}) as store):
            self.assertEqual(self.client.post(url, json=rows).status_code, 401)
            response = self.client.post(url, headers=self.headers(self.user), json=rows)
        self.assertEqual(response.json(), {"shows_added": 1, "episodes_added": 1, "unavailable": [1]})
        self.assertEqual(lookup.call_count, 1)
        store.assert_called_once_with(self.user, [{"tmdb_id": 11, "season_number": 1, "episode_number": 2,
                                                 "watched_at": "2024-01-01T00:00:00+00:00"}])
