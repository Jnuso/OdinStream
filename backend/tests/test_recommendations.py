import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from threading import Event
from unittest.mock import Mock, patch
from uuid import uuid4

import httpx
import jwt
import psycopg
from fastapi.testclient import TestClient

from app.accounts import preference_store
from app.auth import AuthenticatedUser
from app.catalog import clear_tmdb_cache, tmdb_get
from app.errors import APIError
from app.library import library_store
from app.main import app
from app.movielens import MovieLensMatch
from app.recommendation_cache import RecommendationCache
from app.recommendation_signals import MAX_RECENT_RATINGS
from app.recommendations import MAX_DISCOVER_PAGES, MAX_TMDB_CALLS, rating_signals
from app.settings import Settings, get_settings
from scripts.evaluate_recommendations import Evaluation, Scenario, scenario_issues


class FakePreferences:
    def __init__(self, genres, services=()):
        self.genres = genres
        self.services = services

    def get(self, user_id):
        return {"favorite_genres": list(self.genres), "streaming_services": list(self.services)}


class FakeLibrary:
    def excluded_candidates(self, user_id, keys):
        self.checked.append(keys)
        return ({(row["media_type"], row["tmdb_id"]) for row in self.rows} | self.history_exclusions) & keys

    def __init__(self, rows, history_exclusions=()):
        self.rows = rows
        self.history_exclusions = set(history_exclusions)
        self.checked = []

    def recommendation_titles(self, user_id):
        return list(self.rows)


def discover_result(ids, media_type):
    return {"results": [{"id": tmdb_id, "media_type": media_type, "popularity": 100 - index,
                         "title" if media_type == "movie" else "name": f"Title {tmdb_id}",
                         "poster_path": None, "overview": "", "release_date": "2024-01-01"}
                        for index, tmdb_id in enumerate(ids)]}


class RecommendationScorecardTest(unittest.TestCase):
    def test_scorecard_enforces_fill_relevance_and_call_budget_separately(self):
        picks = (("movie", 1), ("movie", 2))
        case = Scenario("Fixture", (), {picks[0]: 3, picks[1]: 1}, limit=2)
        success = Evaluation(200, picks, 16, 0, 1.0)
        self.assertEqual(scenario_issues(case, success), [])
        self.assertEqual(scenario_issues(case, replace(success, picks=())), ["returned 0 picks, expected at least 2"])
        self.assertEqual(scenario_issues(case, replace(success, ndcg=0.85)), ["nDCG 0.850 is below 0.900"])
        with patch("app.recommendations.MAX_TMDB_CALLS", 17):
            self.assertEqual(scenario_issues(case, replace(success, calls=17)), ["used 17 TMDB calls, budget is 16"])

        constrained = replace(case, minimum_picks=1, minimum_ndcg=0.80)
        self.assertEqual(scenario_issues(constrained, replace(success, picks=picks[:1], ndcg=0.85)), [])


class RecommendationTest(unittest.TestCase):
    def setUp(self):
        self.secret = "a-test-secret-that-is-longer-than-32-bytes"
        self.settings = Settings("https://example.supabase.co", self.secret, "", ())
        app.dependency_overrides[get_settings] = lambda: self.settings
        self.client = TestClient(app, client=(self.id(), 50000))
        self.user = str(uuid4())

    def tearDown(self):
        app.dependency_overrides.clear()

    def headers(self, user_id=None):
        token = jwt.encode({"sub": user_id or self.user, "aud": "authenticated", "iss": self.settings.issuer,
                            "exp": int(time.time()) + 600, "role": "authenticated"}, self.secret,
                           algorithm="HS256")
        return {"Authorization": "Bearer " + token}

    def run_with(self, genres, library_rows, results, *, limit=12):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(genres)
        app.dependency_overrides[library_store] = lambda: FakeLibrary(library_rows)
        with patch("app.recommendations.tmdb_get", side_effect=lambda path, params=None, **_: results(path)):
            return self.client.get("/api/me/recommendations", params={"limit": limit}, headers=self.headers())

    def test_public_home_picks_fill_six_distinct_genre_rows(self):
        def discover(path, params, **_):
            genre_id = params["with_genres"]
            page = params.get("page", 1)
            start = 1000 * genre_id + 100 * page
            return {**discover_result([1, *range(start, start + 7)], path.rsplit("/", 1)[1]),
                    "page": page, "total_pages": 2}

        with patch("app.recommendations.tmdb_get", side_effect=discover) as tmdb:
            response = self.client.get("/api/catalog/home-picks")

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["basis"], "popular")
        self.assertEqual(len(result["rows"]), 6)
        for media_type in ("movie", "tv"):
            rows = [row for row in result["rows"] if row["media_type"] == media_type]
            self.assertEqual(len({row["genre_id"] for row in rows}), 3)
            self.assertTrue(all(len(row["items"]) == 12 for row in rows))
            self.assertEqual(len({item["id"] for row in rows for item in row["items"]}), 36)
        self.assertEqual(tmdb.call_count, 12)

    def test_home_picks_use_taste_and_viewing_history_and_filter_saved_services(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Horror"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([{"media_type": "tv", "tmdb_id": 90, "status": "completed"}],
                                                                    history_exclusions={("movie", 1)})

        def catalog(path, params, **_):
            if path == "/tv/90":
                return {"genres": [{"id": 9648}]}
            self.assertEqual(params["with_watch_providers"], "8")
            self.assertEqual(params["with_watch_monetization_types"], "flatrate")
            self.assertEqual(params["watch_region"], "US")
            start = 100 * params["with_genres"]
            return discover_result([1, 90, *range(start, start + 15)], path.rsplit("/", 1)[1])

        with patch("app.recommendations.tmdb_get", side_effect=catalog):
            response = self.client.get("/api/me/recommendations",
                                       params={"view": "home", "streaming_only": True}, headers=self.headers())

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["basis"], "mixed")
        rows = result["rows"]
        self.assertEqual([row["genre"] for row in rows if row["media_type"] == "movie"][0], "Horror")
        self.assertEqual([row["genre"] for row in rows if row["media_type"] == "tv"][0], "Mystery")
        keys = {(item["media_type"], item["id"]) for row in rows for item in row["items"]}
        self.assertNotIn(("movie", 1), keys)
        self.assertNotIn(("tv", 90), keys)

    def test_home_picks_use_popular_genres_for_a_new_account_and_replace_an_empty_genre(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def catalog(path, params, **_):
            genre_id = params["with_genres"]
            ids = [] if genre_id == 28 else range(genre_id * 100, genre_id * 100 + 15)
            return discover_result(ids, path.rsplit("/", 1)[1])

        with patch("app.recommendations.tmdb_get", side_effect=catalog):
            response = self.client.get("/api/me/recommendations", params={"view": "home"}, headers=self.headers())

        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["basis"], "popular")
        self.assertEqual([row["genre"] for row in result["rows"] if row["media_type"] == "movie"],
                         ["Comedy", "Drama", "Animation"])
        self.assertEqual(len(result["rows"]), 6)
        self.assertTrue(all(len(row["items"]) == 12 for row in result["rows"]))

    def test_result_cache_is_private_and_invalidated_after_preferences_change(self):
        self.settings = replace(self.settings, database_url="fixture")
        preferences = Mock()
        preferences.save.return_value = {"favorite_genres": ["Drama"], "streaming_services": []}
        app.dependency_overrides[preference_store] = lambda: preferences
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        path = "/api/me/recommendations"
        headers = self.headers()
        other = self.headers(str(uuid4()))
        with (patch("app.accounts.setup_complete", return_value=True),
              patch("app.recommendations.build_recommendations", return_value={"items": [], "basis": "popular"}) as build):
            self.assertEqual(self.client.get(path, headers=headers).status_code, 200)
            response = self.client.get(path, headers=headers)
            self.assertEqual(response.headers["Cache-Control"], "private, no-store")
            self.assertEqual(build.call_count, 1)
            self.assertEqual(self.client.get(path, params={"streaming_only": True}, headers=headers).status_code, 200)
            self.assertEqual(self.client.get(path, params={"limit": 1}, headers=headers).status_code, 200)
            self.assertEqual(self.client.get(path, headers=other).status_code, 200)
            self.assertEqual(build.call_count, 4)
            preferences.save.side_effect = APIError(503, "database_unavailable", "Try again later.")
            failed = self.client.put("/api/me/preferences", headers=headers, json=preferences.save.return_value)
            self.assertEqual(failed.status_code, 503)
            self.assertEqual(self.client.get(path, headers=headers).status_code, 200)
            self.assertEqual(build.call_count, 4)

            preferences.save.side_effect = None
            self.assertEqual(self.client.put("/api/me/preferences", headers=headers, json=preferences.save.return_value).status_code, 200)
            self.assertEqual(self.client.get(path, headers=other).status_code, 200)
            self.assertEqual(self.client.get(path, headers=headers).status_code, 200)
            self.assertEqual(build.call_count, 5)

    def test_invalidation_prevents_an_inflight_result_becoming_cached(self):
        cache = RecommendationCache()
        key = (False, 12)
        pending, _ = cache.read(self.user, key)
        cache.invalidate(self.user)
        current, _ = cache.read(self.user, key)
        cache.store(self.user, key, pending, {"items": []})
        self.assertIsNone(cache.read(self.user, key)[1])
        cache.store(self.user, key, current, {"items": [1]})
        self.assertEqual(cache.read(self.user, key)[1], {"items": [1]})

    def test_result_cache_expires_after_three_minutes(self):
        cache = RecommendationCache()
        key = (False, 12)
        with patch("app.recommendation_cache.monotonic", return_value=100) as clock:
            viewer, _ = cache.read(self.user, key)
            cache.store(self.user, key, viewer, {"items": [1]})
            clock.return_value = 279
            self.assertEqual(cache.read(self.user, key)[1], {"items": [1]})
            clock.return_value = 280
            self.assertIsNone(cache.read(self.user, key)[1])

    def test_movielens_flag_admits_verified_candidates_and_falls_back(self):
        ratings = [{"media_type": "movie", "tmdb_id": id_, "title_name": "Arrival", "rating": 5}
                   for id_ in (91, 92, 93)]
        catalog = discover_result([27, 28], "movie")
        def results(path):
            if path == "/movie/56":
                return {"id": 56, "title": "Collaborative Pick", "genres": [], "adult": False}
            if path == "/movie/57":
                self.fail("Saved title should be excluded before fetching its details")
            if path == "/discover/movie":
                return catalog
            return {"results": []}

        with (patch("app.recommendations.rating_signals", return_value=ratings),
              patch("app.recommendations.movie_matches", return_value=[
                  MovieLensMatch(56, "Arrival", 91, 0.8),
                  MovieLensMatch(57, "Arrival", 91, 0.7),
              ]) as movie_matches):
            library = [{"media_type": "movie", "tmdb_id": 57, "status": "watched"}]
            baseline = self.run_with(["Drama"], library, results, limit=2)
            self.assertEqual(baseline.status_code, 200)
            movie_matches.assert_not_called()
            self.settings = replace(self.settings, movielens_model_version="test-model")
            comparison = self.run_with(["Drama"], library, results, limit=2)
            self.assertEqual(comparison.status_code, 200)
            ids = [item["id"] for item in comparison.json()["items"]]
            self.assertIn(56, ids)
            self.assertNotIn(57, ids)
            pick = next(item for item in comparison.json()["items"] if item["id"] == 56)
            self.assertEqual((pick["reason"], pick["reason_type"]), ("Arrival", "high_rating"))

            movie_matches.return_value = None
            fallback = self.run_with(["Drama"], library, results, limit=2)
            self.assertEqual(fallback.json(), baseline.json())

    def test_genre_matches_are_ranked_and_labelled(self):
        results = lambda path: discover_result([1, 2] if path.endswith("movie") else [3], path.split("/")[-1])
        response = self.run_with(["Drama"], [], results)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["basis"], "genres")
        self.assertEqual(len(body["items"]), 3)
        self.assertTrue(all(item["reason"] == "Drama" for item in body["items"]))

    def test_basis_uses_evidence_from_returned_picks(self):
        person = {"id": 1, "name": "Favorite actor"}
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        for streaming_only, genres, credits, basis, reason in (
            (True, [], [], "popular", None),
            (False, ["Drama"], [20], "genres", "genre"),
        ):
            with self.subTest(streaming_only=streaming_only, basis=basis):
                app.dependency_overrides[preference_store] = lambda: FakePreferences(genres, ["Netflix"])

                def results(path, params, **_):
                    if path == "/person/1/combined_credits":
                        return {"cast": discover_result(credits, "movie")["results"]}
                    if path == "/discover/movie":
                        return discover_result([11], "movie")
                    return {"results": []}

                with (patch("app.recommendations.favorite_signals", return_value=([], [person])),
                      patch("app.recommendations.tmdb_get", side_effect=results)):
                    response = self.client.get("/api/me/recommendations",
                                               params={"limit": 1, "streaming_only": streaming_only},
                                               headers=self.headers())

                self.assertEqual(response.status_code, 200)
                body = response.json()
                self.assertEqual([(item["id"], item["reason_type"]) for item in body["items"]], [(11, reason)])
                self.assertEqual(body["basis"], basis)

    def test_unfiltered_refill_prefers_an_alternative_when_the_only_title_match_has_an_audience_mismatch(self):
        seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite adult show", "genre_ids": []}

        for certification, alternatives, expected_id, expected_reason in (
            ("TV-MA", [3], 3, None),
            ("TV-MA", [], 2, None),
            (None, [3], 2, "favorite_title"),
        ):
            with self.subTest(certification=certification, alternatives=alternatives):
                requests = []

                def results(path):
                    requests.append(path)
                    if path == "/tv/1/recommendations":
                        related = discover_result([2], "tv")
                        related["results"][0]["genre_ids"] = [10762]
                        return related
                    if path == "/tv/1/content_ratings":
                        return {"results": [{"iso_3166_1": "US", "rating": certification}]}
                    if path == "/trending/all/week":
                        return discover_result(alternatives, "tv")
                    return {"results": []}

                with patch("app.recommendations.favorite_signals", return_value=([seed], [])):
                    response = self.run_with([], [], results, limit=1)

                self.assertEqual(response.status_code, 200)
                body = response.json()
                self.assertEqual(body["basis"], "popular" if certification else "favorites")
                self.assertEqual([(item["id"], item["reason_type"]) for item in body["items"]],
                                 [(expected_id, expected_reason)])
                self.assertEqual("/trending/all/week" in requests, certification is not None)

    def test_streaming_ranks_an_eligible_generic_pick_ahead_of_an_audience_mismatch(self):
        seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite adult show", "genre_ids": []}
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/tv/1":
                return {"recommendations": discover_result([2], "tv"),
                        "content_ratings": {"results": [{"iso_3166_1": "US", "rating": "TV-MA"}]}}
            if path == "/discover/tv":
                page = discover_result([2, 3], "tv")
                page["results"][0]["genre_ids"] = [10762]
                return page
            self.assertEqual(path, "/discover/movie")
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([seed], [])),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=1", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason_type"]) for item in response.json()["items"]], [(3, None)])
        self.assertEqual(tmdb.call_count, 3)

    def test_streaming_checks_known_audience_mismatches_only_to_fill_remaining_slots(self):
        seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite adult show", "genre_ids": []}
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        for has_generic, first_eligible, expected_id, expected_checks in (
            (True, True, 20, []),
            (False, True, 2, ["/tv/2/watch/providers"]),
            (False, False, 3, ["/tv/2/watch/providers", "/tv/3/watch/providers"]),
        ):
            with self.subTest(has_generic=has_generic, first_eligible=first_eligible):
                def catalog(path, params, **_):
                    if path == "/tv/1":
                        kids = discover_result(range(2, 10), "tv")
                        for row in kids["results"]:
                            row["genre_ids"] = [10762]
                        return {"recommendations": kids,
                                "content_ratings": {"results": [{"iso_3166_1": "US", "rating": "TV-MA"}]}}
                    if path == "/discover/tv" and has_generic:
                        return discover_result([20], "tv")
                    if path.endswith("/watch/providers"):
                        offer = "rent" if path == "/tv/2/watch/providers" and not first_eligible else "flatrate"
                        return {"results": {"US": {offer: [{"provider_id": 8}]}}}
                    return {"results": []}

                with (patch("app.recommendations.favorite_signals", return_value=([seed], [])),
                      patch("app.recommendations.tmdb_get", side_effect=catalog) as tmdb):
                    response = self.client.get("/api/me/recommendations?streaming_only=true&limit=1",
                                               headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], [expected_id])
                self.assertEqual([call.args[0] for call in tmdb.call_args_list
                                  if call.args[0].endswith("/watch/providers")], expected_checks)
                self.assertEqual(tmdb.call_count, 3 + len(expected_checks))

    def test_discover_fills_missing_summary_fields_from_other_sources_for_the_same_title(self):
        favorites = [
            {"media_type": "movie", "tmdb_id": 1, "name": "Favorite movie", "genre_ids": []},
            {"media_type": "tv", "tmdb_id": 1, "name": "Favorite show", "genre_ids": []},
        ]
        related = {kind: discover_result([10], kind) for kind in ("movie", "tv")}
        movie = related["movie"]["results"][0]
        movie.update(overview="Original synopsis", release_date=None)
        show = related["tv"]["results"][0]

        def results(path):
            if path == "/movie/1/recommendations":
                return related["movie"]
            if path == "/tv/1/recommendations":
                return related["tv"]
            if path == "/discover/movie":
                return {"results": [{"id": 10, "title": "Catalog movie", "poster_path": "/movie.jpg",
                                     "overview": "Catalog synopsis", "release_date": "2025-05-02"}]}
            if path == "/discover/tv":
                return {"results": [{"id": 10, "name": "Catalog show", "poster_path": "/show.jpg",
                                     "overview": "Show synopsis", "first_air_date": "2025-06-03"}]}
            return {"results": []}

        with patch("app.recommendations.favorite_signals", return_value=(favorites, [])):
            response = self.run_with(["Drama"], [], results, limit=2)

        self.assertEqual(response.status_code, 200)
        items = {item["media_type"]: item for item in response.json()["items"]}
        self.assertEqual(
            [(items[kind]["poster_path"], items[kind]["release_date"], items[kind]["overview"], items[kind]["reason"])
             for kind in ("movie", "tv")],
            [("/movie.jpg", "2025-05-02", "Original synopsis", "Favorite movie"),
             ("/show.jpg", "2025-06-03", "Show synopsis", "Favorite show")],
        )
        self.assertIsNone(movie["poster_path"])
        self.assertIsNone(movie["release_date"])
        self.assertIsNone(show["poster_path"])
        self.assertNotIn("first_air_date", show)

    def test_streaming_filter_uses_saved_providers_with_and_without_genres(self):
        for genres in ([], ["Drama"]):
            with self.subTest(genres=genres):
                app.dependency_overrides[preference_store] = lambda: FakePreferences(genres, ["Netflix", "Max"])
                app.dependency_overrides[library_store] = lambda: FakeLibrary([])
                with patch("app.recommendations.tmdb_get", return_value={"results": []}) as tmdb:
                    response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())
                self.assertEqual(response.status_code, 200)
                self.assertEqual({call.args[0] for call in tmdb.call_args_list}, {"/discover/movie", "/discover/tv"})
                self.assertEqual(tmdb.call_count, 4)
                for index, (_, params) in enumerate(call.args for call in tmdb.call_args_list):
                    self.assertEqual(params["with_watch_providers"], "8|384|1899")
                    self.assertEqual(params["watch_region"], "US")
                    self.assertEqual(params["with_watch_monetization_types"], "flatrate")
                    self.assertEqual("with_genres" in params, bool(genres) and index < 2)
                    self.assertEqual(params["vote_count.gte"], 50 if index < 2 else 10)

    def test_watched_and_completed_titles_are_excluded(self):
        def results(path):
            if not path.startswith("/discover/"):
                return {"results": []}
            return discover_result([1, 2] if path.endswith("movie") else [3], path.split("/")[-1])

        library = [
            {"media_type": "movie", "tmdb_id": 1, "status": "watched"},
            {"media_type": "tv", "tmdb_id": 3, "status": "completed"},
        ]
        body = self.run_with(["Drama"], library, results).json()
        self.assertEqual([(item["media_type"], item["id"]) for item in body["items"]], [("movie", 2)])

    def test_filtered_genres_share_one_discover_query_per_media_type(self):
        genres = ["Drama", "Fantasy", "Science Fiction", "Western", "Romance"]
        app.dependency_overrides[preference_store] = lambda: FakePreferences(genres, ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            self.assertEqual(params["watch_region"], "US")
            self.assertEqual(params["with_watch_providers"], "8")
            self.assertEqual(params["with_watch_monetization_types"], "flatrate")
            if path == "/discover/movie":
                self.assertEqual(params["with_genres"], "14|18|37|878|10749")
                movies = discover_result([1, 2], "movie")
                movies["results"][0]["genre_ids"] = [37]
                movies["results"][1]["genre_ids"] = [18, 37]
                return movies
            self.assertEqual(path, "/discover/tv")
            self.assertEqual(params["with_genres"], "18|37|10765")
            return {"results": []}

        with patch("app.recommendations.tmdb_get", side_effect=results) as tmdb:
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=2", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]], [(2, "Drama"), (1, "Western")])
        self.assertEqual(tmdb.call_count, 2)

    def test_already_saved_watchlist_titles_are_excluded(self):
        results = lambda path: discover_result([1], "movie") if path.endswith("movie") else {"results": []}
        body = self.run_with(["Drama"], [{"media_type": "movie", "tmdb_id": 1, "status": "watchlist"}], results).json()
        self.assertEqual(len(body["items"]), 0)

    def test_new_user_gets_popular_titles(self):
        trending = {"results": [
            {"id": 10, "media_type": "movie", "popularity": 9, "title": "Popular", "poster_path": None},
            {"id": 11, "media_type": "person", "popularity": 9, "name": "Someone"},
        ]}
        body = self.run_with([], [], lambda path: trending).json()
        self.assertEqual(body["basis"], "popular")
        self.assertEqual([(item["media_type"], item["id"]) for item in body["items"]], [("movie", 10)])
        self.assertIsNone(body["items"][0]["reason"])

    def test_popular_picks_sort_deterministically_with_malformed_popularity(self):
        scores = {
            1: None, 2: "900", 3: 0, 4: 0.75, 5: 0.25,
            6: -2, 7: True, 8: float("inf"), 9: float("nan"),
        }
        for title_ids in (list(scores), list(reversed(scores))):
            with self.subTest(title_ids=title_ids):
                page = discover_result(title_ids, "movie")
                for item in page["results"]:
                    item["popularity"] = scores[item["id"]]
                response = self.run_with([], [], lambda _: page, limit=len(scores))

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], [4, 5, 1, 2, 3, 6, 7, 8, 9])

    def test_duplicate_candidate_can_reuse_popularity_from_a_later_source(self):
        seed = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite", "genre_ids": []}
        related = discover_result([8, 9], "movie")
        related["results"][0]["popularity"] = None
        related["results"][1]["popularity"] = 8
        catalog = discover_result([8, 9], "movie")
        catalog["results"][0]["popularity"] = 20
        catalog["results"][1]["popularity"] = 50

        def results(path):
            if path == "/movie/1/recommendations":
                return related
            if path == "/discover/movie":
                return catalog
            return {"results": []}

        with patch("app.recommendations.favorite_signals", return_value=([seed], [])):
            response = self.run_with(["Drama"], [], results, limit=2)

        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [8, 9])
        self.assertIsNone(related["results"][0]["popularity"])
        self.assertEqual(related["results"][1]["popularity"], 8)

    def test_generic_picks_make_room_for_both_media_types(self):
        movies = discover_result(range(1, 11), "movie")
        shows = discover_result([1], "tv")
        shows["results"][0]["popularity"] = 70
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/trending/all/week":
                return {"results": movies["results"] + shows["results"]}
            return movies if path == "/discover/movie" else shows

        for streaming_only, genres in ((False, []), (True, []), (False, ["Drama"])):
            with self.subTest(streaming_only=streaming_only, genres=genres):
                services = ["Netflix"] if streaming_only else []
                app.dependency_overrides[preference_store] = lambda: FakePreferences(genres, services)
                with patch("app.recommendations.tmdb_get", side_effect=results) as tmdb:
                    response = self.client.get("/api/me/recommendations", headers=self.headers(),
                                               params={"limit": 5, "streaming_only": streaming_only})

                self.assertEqual(response.status_code, 200)
                items = response.json()["items"]
                expected = [("movie", 1), ("movie", 2), ("movie", 3), ("tv", 1), ("movie", 4)]
                if genres:
                    expected = [("movie", title_id) for title_id in range(1, 6)]
                self.assertEqual([(item["media_type"], item["id"]) for item in items], expected)
                self.assertEqual([item["reason_type"] for item in items], ["genre" if genres else None] * 5)
                self.assertEqual(tmdb.call_count, 2 if streaming_only or genres else 1)

    def test_popular_media_variety_continues_from_trending_into_catalog_refill(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/trending/all/week":
                return discover_result([1, 2, 3], "movie")
            if path == "/discover/movie":
                return discover_result(range(1, 7), "movie")
            self.assertEqual(path, "/discover/tv")
            shows = discover_result([1], "tv")
            shows["results"][0]["popularity"] = 50
            return shows

        with patch("app.recommendations.tmdb_get", side_effect=results) as tmdb:
            response = self.client.get("/api/me/recommendations", params={"limit": 5}, headers=self.headers())

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["basis"], "popular")
        self.assertEqual([(item["media_type"], item["id"]) for item in body["items"]],
                         [("movie", 1), ("movie", 2), ("movie", 3), ("tv", 1), ("movie", 4)])
        self.assertCountEqual([call.args[0] for call in tmdb.call_args_list],
                              ["/trending/all/week", "/discover/movie", "/discover/tv"])

    def test_concurrent_viewers_share_public_trending_but_keep_their_own_exclusions(self):
        first_user = self.user
        second_user = str(uuid4())
        entered, release, shared = Event(), Event(), Event()
        upstream = []

        class LibraryByViewer:
            def recommendation_titles(self, user_id):
                return []

            def excluded_candidates(self, user_id, keys):
                return keys & {("tv", 1)} if user_id == first_user else set()

        def transport(request):
            upstream.append(request.url.path)
            entered.set()
            if not release.wait(5):
                raise AssertionError("TMDB fixture did not receive its release signal")
            return httpx.Response(200, json=discover_result([1, 2], "tv"))

        def observed_tmdb(path, params=None, *, timeout, on_event):
            def record(event):
                on_event(event)
                if event == "shared":
                    shared.set()

            return tmdb_get(path, params, timeout=timeout, on_event=record)

        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = LibraryByViewer
        clear_tmdb_cache()
        self.addCleanup(clear_tmdb_cache)
        route = "/api/me/recommendations?limit=1"
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(transport)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client),
              patch("app.recommendations.tmdb_get", side_effect=observed_tmdb),
              ThreadPoolExecutor(max_workers=2) as workers,
              self.assertLogs("uvicorn.error.odinstream.recommendations", level="INFO") as logs):
            first = workers.submit(self.client.get, route, headers=self.headers(first_user))
            try:
                self.assertTrue(entered.wait(5))
                second = workers.submit(self.client.get, route, headers=self.headers(second_user))
                self.assertTrue(shared.wait(5))
            finally:
                release.set()
            first_response = first.result(5)
            second_response = second.result(5)

        self.assertEqual((first_response.status_code, second_response.status_code), (200, 200))
        self.assertEqual([item["id"] for item in first_response.json()["items"]], [2])
        self.assertEqual([item["id"] for item in second_response.json()["items"]], [1])
        self.assertEqual(upstream, ["/3/trending/all/week"])
        self.assertTrue(any("upstream_requests=0" in line and "shared_lookups=1" in line for line in logs.output))

    def test_empty_genre_results_fall_back_to_eligible_trending_titles(self):
        def results(path):
            if path.startswith("/discover/"):
                return discover_result([1], "movie") if path.endswith("movie") else {"results": []}
            if path == "/trending/all/week":
                trending = discover_result([1, 2, 3], "movie")
                trending["results"][1]["adult"] = True
                return trending
            return {"results": []}

        library_rows = [{"media_type": "movie", "tmdb_id": 1, "status": "watchlist"}]
        body = self.run_with(["Drama"], library_rows, results).json()
        self.assertEqual(body["basis"], "popular")
        self.assertEqual([item["id"] for item in body["items"]], [3])

    def test_sparse_genre_picks_stay_ahead_of_eligible_trending_fillers(self):
        def results(path):
            if path == "/discover/movie":
                return discover_result([1], "movie")
            if path == "/trending/all/week":
                movies = discover_result([1, 2, 3, 4], "movie")["results"]
                movies[2]["adult"] = True
                show = discover_result([2], "tv")["results"][0]
                return {"results": [*movies, show]}
            return {"results": []}

        library_rows = [{"media_type": "movie", "tmdb_id": 2, "status": "watched"}]
        body = self.run_with(["Drama"], library_rows, results, limit=3).json()

        self.assertEqual(body["basis"], "genres")
        self.assertEqual([(item["media_type"], item["id"], item["reason_type"]) for item in body["items"]],
                         [("movie", 1, "genre"), ("tv", 2, None), ("movie", 4, None)])

    def test_unavailable_trending_refill_preserves_personalized_picks(self):
        def results(path):
            if path == "/discover/movie":
                return discover_result([1], "movie")
            if path == "/trending/all/week":
                raise APIError(503, "catalog_unavailable", "busy")
            return {"results": []}

        response = self.run_with(["Drama"], [], results, limit=3)
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [1])

    def test_exhausted_trending_refills_from_catalog_without_repeating_library_titles(self):
        library_rows = [{"media_type": "movie", "tmdb_id": title_id, "status": "watched"} for title_id in (1, 2, 3)]
        calls = []

        def results(path):
            calls.append(path)
            if path == "/trending/all/week":
                return discover_result([1, 2, 3], "movie")
            if path == "/discover/movie":
                movies = discover_result([1, 4, 5, 6], "movie")
                movies["results"][1]["adult"] = True
                return movies
            if path == "/discover/tv":
                return discover_result([2], "tv")
            return {"results": []}

        response = self.run_with([], library_rows, results, limit=3)

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["basis"], "popular")
        self.assertEqual([(item["media_type"], item["id"], item["reason_type"]) for item in body["items"]],
                         [("tv", 2, None), ("movie", 5, None), ("movie", 6, None)])
        self.assertEqual(sum(path.startswith("/discover/") for path in calls), 2)
        self.assertLessEqual(len(calls), MAX_TMDB_CALLS)

    def test_unfiltered_general_refill_uses_a_second_page_when_popular_titles_are_excluded(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([
            {"media_type": "movie", "tmdb_id": title_id} for title_id in (1, 2)
        ])

        for limit, second_page_available, expected, expected_pages in (
            (3, True, [25, 26, 29], [1, 2]),
            (3, False, [25, 26], [1, 2]),
            (2, True, [25, 26], [1]),
            (4, True, [25, 26, 29], [1, 2]),
        ):
            with self.subTest(limit=limit, second_page_available=second_page_available):
                def results(path, params, **_):
                    if path == "/trending/all/week":
                        titles = discover_result([1], "movie")["results"] + discover_result([25], "tv")["results"]
                        return {"results": titles}
                    if path == "/discover/tv":
                        return {**discover_result([25, 26], "tv"), "total_pages": 1}
                    self.assertEqual(path, "/discover/movie")
                    if params.get("page", 1) == 1:
                        return {**discover_result([1, 2], "movie"), "total_pages": 3}
                    self.assertEqual(params["page"], 2)
                    if not second_page_available:
                        raise APIError(503, "catalog_unavailable", "Second page unavailable")
                    next_page = discover_result([2, 28, 29, 29], "movie")
                    next_page["results"][1]["adult"] = True
                    return {**next_page, "total_pages": 3}

                with patch("app.recommendations.tmdb_get", side_effect=results) as tmdb:
                    response = self.client.get("/api/me/recommendations", params={"limit": limit}, headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["basis"], "popular")
                self.assertEqual([item["id"] for item in response.json()["items"]], expected)
                self.assertEqual([params.get("page", 1) for path, params in (call.args for call in tmdb.call_args_list)
                                  if path == "/discover/movie"], expected_pages)

    def test_catalog_refill_keeps_trending_picks_when_one_catalog_lookup_fails(self):
        def results(path):
            if path == "/trending/all/week":
                return discover_result([1], "movie")
            if path == "/discover/movie":
                raise APIError(503, "catalog_unavailable", "busy")
            return {"results": [{"id": 2, "name": "Unlabelled TV catalog pick"}]}

        response = self.run_with([], [], results, limit=2)
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["media_type"], item["id"]) for item in response.json()["items"]], [("movie", 1), ("tv", 2)])

    def test_catalog_refill_prefers_fresh_alternatives_to_low_rated_matches(self):
        rating = {"media_type": "movie", "tmdb_id": 1, "title_name": "Disliked title", "rating": 1}

        for catalog_available, limit, expected in ((True, 1, [11]), (True, 2, [11, 10]), (False, 1, [10])):
            with self.subTest(catalog_available=catalog_available, limit=limit):
                requests = []

                def results(path):
                    requests.append(path)
                    if path in ("/trending/all/week", "/movie/1/recommendations"):
                        return discover_result([10], "movie")
                    if not catalog_available:
                        raise APIError(503, "catalog_unavailable", "Catalog temporarily unavailable")
                    return discover_result([10, 11], "movie") if path == "/discover/movie" else {"results": []}

                with patch("app.recommendations.rating_signals", return_value=[rating]):
                    response = self.run_with([], [], results, limit=limit)

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], expected)
                self.assertCountEqual(requests, ["/movie/1/recommendations", "/trending/all/week",
                                                 "/discover/movie", "/discover/tv"])

    def test_malformed_catalog_and_credits_can_fall_back_to_a_valid_page(self):
        person = {"id": 7, "name": "Favorite person"}
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/person/7/combined_credits":
                return {"cast": 17, "crew": {"job": "Director"}}
            if path == "/discover/tv" and "with_genres" not in params:
                return discover_result([12], "tv")
            return {"results": 17, "total_pages": 3}

        for streaming_only in (False, True):
            with self.subTest(streaming_only=streaming_only):
                services = ["Netflix"] if streaming_only else []
                app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], services)
                with (patch("app.recommendations.favorite_signals", return_value=([], [person])),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations", headers=self.headers(),
                                               params={"limit": 1, "streaming_only": streaming_only})

                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["media_type"], item["id"]) for item in response.json()["items"]], [("tv", 12)])
                self.assertFalse(any("page" in (call.args[1] or {}) for call in tmdb.call_args_list))

    def test_invalid_catalog_result_lists_are_distinct_from_empty_lists(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        for streaming_only in (False, True):
            for payload, status in (({"results": {}}, 503), ({"results": []}, 200)):
                with (self.subTest(streaming_only=streaming_only, status=status),
                      patch("app.recommendations.tmdb_get", return_value=payload)):
                    response = self.client.get("/api/me/recommendations", headers=self.headers(),
                                               params={"streaming_only": streaming_only})

                    self.assertEqual(response.status_code, status)
                    self.assertEqual(response.json()["items"] if status == 200 else response.json()["error"],
                                     [] if status == 200 else "recommendations_unavailable")

    def test_recommendation_retry_reads_fresh_catalog_after_malformed_responses(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        recovered = False
        paths = []

        def transport(request):
            paths.append(request.url.path)
            data = discover_result([11], "movie") if recovered else {"results": {"invalid": True}}
            return httpx.Response(200, json=data)

        clear_tmdb_cache()
        self.addCleanup(clear_tmdb_cache)
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(transport)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client)):
            endpoint = "/api/me/recommendations?limit=1"
            first = self.client.get(endpoint, headers=self.headers())
            self.assertEqual(first.status_code, 503)
            recovered = True
            second = self.client.get(endpoint, headers=self.headers())
            third = self.client.get(endpoint, headers=self.headers())

        self.assertEqual(second.status_code, 200)
        self.assertEqual([item["id"] for item in second.json()["items"]], [11])
        self.assertEqual(third.json(), second.json())
        self.assertCountEqual(paths, ["/3/trending/all/week", "/3/discover/movie", "/3/discover/tv", "/3/trending/all/week"])

    def test_catalog_refill_recovers_when_weekly_trending_is_empty_or_unavailable(self):
        for trending_unavailable in (False, True):
            with self.subTest(trending_unavailable=trending_unavailable):
                def results(path):
                    if path == "/trending/all/week" and trending_unavailable:
                        raise APIError(503, "catalog_unavailable", "busy")
                    if path == "/discover/movie":
                        raise APIError(503, "catalog_unavailable", "busy")
                    if path == "/discover/tv":
                        return discover_result([12], "tv")
                    return {"results": []}

                response = self.run_with([], [], results, limit=1)

                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["basis"], "popular")
                self.assertEqual([(item["media_type"], item["id"], item["reason_type"])
                                  for item in response.json()["items"]], [("tv", 12, None)])

    def test_timed_out_trending_leaves_time_for_catalog_refill(self):
        release_trending = Event()

        def results(path):
            if path == "/trending/all/week":
                release_trending.wait(5)
            if path == "/discover/movie":
                return discover_result([14], "movie")
            return {"results": []}

        try:
            with patch("app.recommendations.TMDB_DEADLINE_SECONDS", 1):
                response = self.run_with([], [], results, limit=1)
            self.assertEqual(response.status_code, 200)
            self.assertEqual([item["id"] for item in response.json()["items"]], [14])
        finally:
            release_trending.set()

    def test_filtered_empty_genre_results_fall_back_to_subscription_discover(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            self.assertTrue(path.startswith("/discover/"))
            self.assertEqual(params["with_watch_monetization_types"], "flatrate")
            self.assertEqual(params["watch_region"], "US")
            self.assertEqual(params["with_watch_providers"], "8")
            if "with_genres" in params or path.endswith("tv"):
                return {"results": []}
            return discover_result([1], "movie")

        with patch("app.recommendations.tmdb_get", side_effect=results):
            response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [1])

    def test_filtered_sparse_results_fill_from_verified_subscription_discover(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([{"media_type": "movie", "tmdb_id": 2}])

        def results(path, params, **_):
            self.assertTrue(path.startswith("/discover/"))
            self.assertEqual((params["watch_region"], params["with_watch_monetization_types"]), ("US", "flatrate"))
            if path.endswith("tv"):
                return {"results": []}
            if "with_genres" in params:
                return discover_result([1], "movie")
            movies = discover_result([1, 2, 3, 4], "movie")
            movies["results"][-1]["genre_ids"] = [18]
            return movies

        with patch("app.recommendations.tmdb_get", side_effect=results):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=3", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]],
                         [(1, "Drama"), (4, "Drama"), (3, None)])

    def test_services_only_refill_uses_next_page_or_relaxes_votes(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([{"media_type": "movie", "tmdb_id": 1}])

        def results(path, params, **_):
            self.assertEqual(params["with_watch_providers"], "8")
            self.assertEqual(params["with_watch_monetization_types"], "flatrate")
            if path == "/discover/movie":
                self.assertEqual(params["vote_count.gte"], 50)
                if params.get("page") == 2:
                    return {**discover_result([2], "movie"), "total_pages": 3}
                return {**discover_result([1], "movie"), "total_pages": 2}
            self.assertEqual(path, "/discover/tv")
            self.assertNotIn("page", params)
            if params["vote_count.gte"] == 10:
                return discover_result([3], "tv")
            return {"results": [], "total_pages": 0}

        with patch("app.recommendations.tmdb_get", side_effect=results) as tmdb:
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=2", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["media_type"], item["id"]) for item in response.json()["items"]], [("movie", 2), ("tv", 3)])
        self.assertEqual(tmdb.call_count, 4)

    def test_streaming_refill_checks_alternatives_when_only_a_demoted_match_is_available(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        rating = {"media_type": "movie", "tmdb_id": 1, "title_name": "Disliked title", "rating": 1}

        for catalog_available in (True, False):
            with self.subTest(catalog_available=catalog_available):
                def results(path, params, **_):
                    if path == "/movie/1/recommendations":
                        return discover_result([11], "movie")
                    self.assertEqual((params["watch_region"], params["with_watch_providers"],
                                      params["with_watch_monetization_types"]), ("US", "8", "flatrate"))
                    if params["vote_count.gte"] == 50:
                        return discover_result([11], "movie") if path == "/discover/movie" else {"results": []}
                    if not catalog_available:
                        raise APIError(503, "catalog_unavailable", "Catalog temporarily unavailable")
                    return discover_result([12], "tv") if path == "/discover/tv" else discover_result([11], "movie")

                with (patch("app.recommendations.rating_signals", return_value=[rating]),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations?streaming_only=true&limit=1", headers=self.headers())

                self.assertEqual(response.status_code, 200)
                expected = ("tv", 12) if catalog_available else ("movie", 11)
                self.assertEqual([(item["media_type"], item["id"]) for item in response.json()["items"]], [expected])
                self.assertEqual(tmdb.call_count, 5)

    def test_streaming_refill_checks_one_more_page_when_earlier_picks_are_excluded(self):
        library = [{"media_type": "movie", "tmdb_id": title_id} for title_id in (1, 2)]
        app.dependency_overrides[library_store] = lambda: FakeLibrary(library)

        for genres, recovery_page, minimum_votes in (([], 3, 50), (["Drama"], 2, 10)):
            with self.subTest(genres=genres):
                app.dependency_overrides[preference_store] = lambda: FakePreferences(genres, ["Netflix"])

                def results(path, params, **_):
                    self.assertEqual((params["watch_region"], params["with_watch_providers"],
                                      params["with_watch_monetization_types"]), ("US", "8", "flatrate"))
                    if path == "/discover/tv":
                        return {"results": [], "total_pages": 0}
                    self.assertEqual(path, "/discover/movie")
                    if "with_genres" in params:
                        return discover_result([1], "movie")
                    self.assertEqual(params["vote_count.gte"], minimum_votes)
                    page = params.get("page", 1)
                    if page < recovery_page:
                        return {**discover_result([page], "movie"), "total_pages": recovery_page}
                    self.assertEqual(page, recovery_page)
                    payload = discover_result([1, 30, 30, 31], "movie")
                    payload["results"][-1]["adult"] = True
                    return {**payload, "total_pages": recovery_page + 1}

                with patch("app.recommendations.tmdb_get", side_effect=results) as tmdb:
                    response = self.client.get("/api/me/recommendations?streaming_only=true&limit=2",
                                               headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], [30])
                movie_pages = [params.get("page", 1) for path, params in (call.args for call in tmdb.call_args_list)
                               if path == "/discover/movie" and "with_genres" not in params]
                self.assertEqual(movie_pages, list(range(1, recovery_page + 1)))
                self.assertEqual(tmdb.call_count, 5)

    def test_streaming_refill_prefers_more_genre_matches_before_general_picks(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([{"media_type": "movie", "tmdb_id": 1}])

        for limit, budget, first_pick, next_page_works, expected, calls in (
            (1, MAX_TMDB_CALLS, 1, True, [(7, "Drama")], 3),
            (2, MAX_TMDB_CALLS, 1, True, [(7, "Drama"), (8, None)], 5),
            (2, 4, 1, True, [(8, None)], 4),
            (2, 4, 6, True, [(6, "Drama"), (7, "Drama")], 3),
            (2, 4, 6, False, [(6, "Drama"), (8, None)], 4),
        ):
            def results(path, params, **_):
                self.assertEqual((params["watch_region"], params["with_watch_providers"],
                                  params["with_watch_monetization_types"]), ("US", "8", "flatrate"))
                if path == "/discover/tv":
                    return {"results": [], "total_pages": 0}
                if "with_genres" not in params:
                    return discover_result([8], "movie")
                self.assertEqual(params["with_genres"], 18)
                if params.get("page") == 2:
                    if not next_page_works:
                        raise APIError(503, "catalog_unavailable", "Genre page temporarily unavailable")
                    return {**discover_result([7], "movie"), "total_pages": 2}
                return {**discover_result([first_pick], "movie"), "total_pages": 2}

            with (self.subTest(limit=limit, budget=budget, first_pick=first_pick, next_page_works=next_page_works),
                  patch("app.recommendations.MAX_TMDB_CALLS", budget),
                  patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                response = self.client.get("/api/me/recommendations", params={"limit": limit, "streaming_only": True},
                                           headers=self.headers())
                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]], expected)
                self.assertEqual(tmdb.call_count, calls)

    def test_streaming_reports_incomplete_availability_only_for_a_short_verified_list(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        for streaming_only, failure, limit, incomplete in (
            (True, "genre_page", 2, True),
            (True, "initial_tv", 2, True),
            (True, "provider", 2, True),
            (True, None, 2, False),
            (True, "initial_tv", 1, False),
            (False, "initial_tv", 2, False),
        ):
            with self.subTest(streaming_only=streaming_only, failure=failure, limit=limit):
                favorites = ([{"media_type": "movie", "tmdb_id": 1, "name": "Favorite", "genre_ids": []}]
                             if failure == "provider" else [])

                def results(path, params, **_):
                    if path == "/movie/1":
                        return {"recommendations": discover_result([7], "movie"), "release_dates": {"results": []}}
                    if path == "/movie/7" and failure == "provider":
                        raise APIError(503, "catalog_unavailable", "Provider availability temporarily unavailable")
                    if path == "/discover/tv" and failure == "initial_tv":
                        raise APIError(503, "catalog_unavailable", "TV availability temporarily unavailable")
                    if path == "/discover/movie" and "with_genres" in params:
                        if params.get("page") != 2:
                            return {**discover_result([6], "movie"), "total_pages": 2}
                        if failure == "genre_page":
                            raise APIError(503, "catalog_unavailable", "Genre page temporarily unavailable")
                    return {"results": []}

                with (patch("app.recommendations.favorite_signals", return_value=(favorites, [])),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb,
                      self.assertLogs("uvicorn.error.odinstream.recommendations", level="INFO") as logs):
                    response = self.client.get("/api/me/recommendations",
                                               params={"limit": limit, "streaming_only": streaming_only},
                                               headers=self.headers())

                self.assertEqual(response.status_code, 200)
                body = response.json()
                self.assertEqual([item["id"] for item in body["items"]], [6])
                if incomplete:
                    self.assertIs(body["availability_incomplete"], True)
                else:
                    self.assertNotIn("availability_incomplete", body)
                self.assertIn(f"availability_incomplete={incomplete}", logs.output[0])
                self.assertLessEqual(tmdb.call_count, MAX_TMDB_CALLS)

    def test_streaming_refill_restores_taste_signals_for_newly_confirmed_titles(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite film", "genre_ids": []}
        person = {"id": 7, "name": "Favorite actor"}

        def results(path, params, **_):
            if path == "/movie/1":
                related = discover_result([2, 3], "movie")
                related["results"][0].update(poster_path="/earlier.jpg", overview="Synopsis from related titles")
                return {"recommendations": related, "release_dates": {"results": []}}
            if path in ("/movie/2", "/movie/4/watch/providers"):
                raise APIError(503, "catalog_unavailable", "Availability check failed")
            if path == "/movie/3":
                return {"watch/providers": {"results": {"US": {"rent": [{"provider_id": 8}]}}}}
            if path == "/person/7/combined_credits":
                return {"cast": discover_result([4], "movie")["results"]}
            if path == "/discover/movie" and "with_genres" not in params:
                self.assertEqual((params["watch_region"], params["with_watch_providers"],
                                  params["with_watch_monetization_types"]), ("US", "8", "flatrate"))
                page = discover_result([3, 5, 2, 4], "movie")
                page["results"][2]["poster_path"] = "/recovered.jpg"
                page["results"][2]["release_date"] = None
                return page
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([seed], [person])),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=3", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        picks = response.json()["items"]
        self.assertEqual([(item["id"], item["reason"]) for item in picks],
                         [(2, "Favorite film"), (4, "Favorite actor"), (5, None)])
        self.assertEqual(picks[0]["poster_path"], "/recovered.jpg")
        self.assertEqual(picks[0]["overview"], "Synopsis from related titles")
        self.assertEqual(picks[0]["release_date"], "2024-01-01")
        self.assertLessEqual(tmdb.call_count, MAX_TMDB_CALLS)

    def test_malformed_provider_rows_are_inconclusive_and_allow_recovery(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite film", "genre_ids": []}

        def providers(**offers):
            return {"results": {"US": offers}}

        def results(path, params, **_):
            if path == "/movie/1":
                return {"recommendations": discover_result([2, 3, 4, 5], "movie"), "release_dates": {"results": []}}
            if path == "/movie/2/watch/providers":
                return providers(flatrate=[None, {"provider_id": 8}])
            if path == "/movie/5/watch/providers":
                return providers(flatrate=[{"provider_id": 8.0}])
            if (params or {}).get("append_to_response") == "watch/providers,release_dates":
                combinations = {
                    "/movie/2": providers(flatrate=[{"provider_id": 9}, {"provider_id": []}]),
                    "/movie/3": providers(rent=[{"provider_id": 8}]),
                    "/movie/4": providers(flatrate=[{"provider_id": 9}]),
                    "/movie/5": providers(flatrate=[{"provider_id": 8.0}]),
                }
                return {"watch/providers": combinations[path], "release_dates": {"results": []}}
            if path == "/discover/movie" and "with_genres" not in params:
                return discover_result([3, 4, 5], "movie")
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([seed], [])),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=2", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]],
                         [(2, "Favorite film"), (5, "Favorite film")])
        paths = [call.args[0] for call in tmdb.call_args_list]
        self.assertCountEqual([path for path in paths if path.endswith("/watch/providers")],
                              ["/movie/2/watch/providers", "/movie/5/watch/providers"])

    def test_only_the_viewers_ratings_promote_and_demote_related_titles(self):
        first_user = self.user
        ratings = [
            {"media_type": "movie", "tmdb_id": 1, "title_name": "Liked film", "rating": 4.5},
            {"media_type": "movie", "tmdb_id": 2, "title_name": "Disliked film", "rating": 1.5},
        ]

        def results(path):
            if path == "/discover/movie":
                return discover_result([10, 11, 12], "movie")
            if path == "/movie/1/recommendations":
                return discover_result([12, 1], "movie")
            if path == "/movie/2/recommendations":
                return discover_result([10, 13], "movie")
            return {"results": []}

        with patch("app.recommendations.rating_signals", side_effect=lambda viewer, _: ratings if viewer.id == first_user else []):
            personalized = self.run_with(["Drama"], [], results).json()["items"]
            self.user = str(uuid4())
            baseline = self.run_with(["Drama"], [], results).json()["items"]

        self.assertEqual([item["id"] for item in personalized], [12, 11, 10])
        self.assertEqual((personalized[0]["reason_type"], personalized[0]["reason"]), ("high_rating", "Liked film"))
        self.assertEqual([item["id"] for item in baseline], [10, 11, 12])

    def test_unfiltered_genre_results_seek_alternatives_to_weak_disliked_matches(self):
        rating = {"media_type": "movie", "tmdb_id": 1, "title_name": "Disliked title", "rating": 1}

        for catalog_available in (True, False):
            with self.subTest(catalog_available=catalog_available):
                requests = []

                def results(path):
                    requests.append(path)
                    if path == "/movie/1/recommendations" or path == "/discover/movie":
                        return discover_result([11, 12], "movie")
                    if path == "/trending/all/week":
                        if catalog_available:
                            return discover_result([11, 13], "movie")
                        raise APIError(503, "catalog_unavailable", "Catalog temporarily unavailable")
                    return {"results": []}

                with patch("app.recommendations.rating_signals", return_value=[rating]):
                    response = self.run_with(["Drama"], [], results, limit=1)

                self.assertEqual(response.status_code, 200)
                body = response.json()
                expected = (13, None, "popular") if catalog_available else (11, "genre", "genres")
                self.assertEqual([(item["id"], item["reason_type"], body["basis"]) for item in body["items"]], [expected])
                self.assertIn("/trending/all/week", requests)
                self.assertLessEqual(len(requests), MAX_TMDB_CALLS)

    def test_unfiltered_refill_reconsiders_demoted_matches_after_audience_checks(self):
        favorite = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite show", "genre_ids": []}
        rating = {"media_type": "tv", "tmdb_id": 2, "title_name": "Disliked show", "rating": 1}

        for certification, alternatives, expected in (
            ("TV-MA", [4], (4, None)),
            ("TV-MA", [], (3, "genre")),
            ("TV-PG", [4], (3, "favorite_title")),
        ):
            with self.subTest(certification=certification, alternatives=alternatives):
                requests = []

                def results(path):
                    requests.append(path)
                    if path in ("/tv/1/recommendations", "/tv/2/recommendations", "/discover/tv"):
                        page = discover_result([3], "tv")
                        page["results"][0]["genre_ids"] = [18, 10762]
                        return page
                    if path == "/tv/1/content_ratings":
                        return {"results": [{"iso_3166_1": "US", "rating": certification}]}
                    if path == "/trending/all/week":
                        return discover_result(alternatives, "tv")
                    return {"results": []}

                with (patch("app.recommendations.favorite_signals", return_value=([favorite], [])),
                      patch("app.recommendations.rating_signals", return_value=[rating])):
                    response = self.run_with(["Drama"], [], results, limit=1)

                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["id"], item["reason_type"]) for item in response.json()["items"]], [expected])
                self.assertEqual("/trending/all/week" in requests, certification == "TV-MA")
                self.assertLessEqual(len(requests), MAX_TMDB_CALLS)

    def test_related_match_caps_count_distinct_eligible_titles(self):
        ratings = [
            {"media_type": "movie", "tmdb_id": 1, "title_name": "Liked title", "rating": 5},
            {"media_type": "movie", "tmdb_id": 2, "title_name": "Disliked title", "rating": 1},
        ]
        saved_ids = list(range(30, 38))
        library = [{"media_type": "movie", "tmdb_id": title_id} for title_id in saved_ids]

        def results(path):
            if path == "/movie/1/recommendations":
                return discover_result([1, *([11] * 8), *range(12, 20)], "movie")
            if path == "/movie/2/recommendations":
                return discover_result([*saved_ids, 11], "movie")
            return {"results": []}

        with patch("app.recommendations.rating_signals", return_value=ratings):
            response = self.run_with([], library, results, limit=8)

        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [*range(12, 19), 11])

    def test_movie_and_tv_downrank_independently_with_a_single_negative_seed_each(self):
        movie_ratings = [
            {"media_type": "movie", "tmdb_id": 1, "title_name": "Recent low rating", "rating": 1},
            {"media_type": "movie", "tmdb_id": 3, "title_name": "Earlier low rating", "rating": 2},
        ]
        library = [
            {"media_type": "tv", "tmdb_id": 2, "status": "dropped", "updated_at": "2026-11-28"},
            {"media_type": "tv", "tmdb_id": 4, "status": "dropped", "updated_at": "2026-11-15"},
        ]

        for explicitly_rated_tv in (False, True):
            with self.subTest(explicitly_rated_tv=explicitly_rated_tv):
                ratings = movie_ratings.copy()
                if explicitly_rated_tv:
                    ratings.append({"media_type": "tv", "tmdb_id": 5, "title_name": "Low-rated show", "rating": 1})
                requests = []

                def results(path):
                    requests.append(path)
                    if path == "/discover/movie":
                        return discover_result([6, 7], "movie")
                    if path == "/discover/tv":
                        shows = discover_result([8, 6], "tv")
                        shows["results"][0]["popularity"] = 110
                        shows["results"][1]["popularity"] = 105
                        return shows
                    if path == "/movie/1/recommendations":
                        return discover_result([6], "movie")
                    return discover_result([8], "tv")

                with patch("app.recommendations.rating_signals", return_value=ratings):
                    response = self.run_with(["Drama"], library, results, limit=2)

                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["media_type"], item["id"]) for item in response.json()["items"]],
                                 [("tv", 6), ("movie", 7)])
                tv_seed = 5 if explicitly_rated_tv else 2
                self.assertCountEqual(requests, ["/discover/movie", "/discover/tv", "/movie/1/recommendations",
                                                 f"/tv/{tv_seed}/recommendations"])

    def test_discover_retries_when_it_cannot_read_favorite_or_review_exclusions(self):
        self.settings = Settings(self.settings.supabase_url, self.secret, "test-db", ())
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        favorite = {"media_type": "movie", "tmdb_id": 11, "name": "Favorite", "genre_ids": []}
        rated = {"media_type": "movie", "tmdb_id": 12, "title_name": "Reviewed film", "rating": 3}

        def catalog(path, params, **_):
            return discover_result([11, 12, 13], "movie") if path == "/discover/movie" else {"results": []}

        for source, streaming_only in (("favorites", False), ("reviews", True)):
            with (self.subTest(source=source, streaming_only=streaming_only),
                  patch("app.accounts.setup_complete", return_value=True),
                  patch("app.favorite_people.user_connection") as favorites,
                  patch("app.social.user_connection") as reviews,
                  patch("app.recommendations.tmdb_get", side_effect=catalog) as tmdb):
                favorite_conn = favorites.return_value.__enter__.return_value
                favorite_conn.execute.side_effect = lambda sql, _: Mock(
                    **{"fetchall.return_value": [favorite] if "public.favorite_titles" in sql else []}
                )
                review_conn = reviews.return_value.__enter__.return_value
                review_conn.execute.return_value.fetchall.return_value = [rated]
                failing_store = favorites if source == "favorites" else reviews
                failing_store.side_effect = psycopg.OperationalError("Fixture query unavailable")
                params = {"limit": 1, "streaming_only": streaming_only}

                failed = self.client.get("/api/me/recommendations", params=params, headers=self.headers())
                self.assertEqual(failed.status_code, 503)
                self.assertEqual(failed.json()["error"], "recommendations_unavailable")
                tmdb.assert_not_called()

                failing_store.side_effect = None
                retried = self.client.get("/api/me/recommendations", params=params, headers=self.headers())
                self.assertEqual(retried.status_code, 200)
                self.assertEqual([item["id"] for item in retried.json()["items"]], [13])

    def test_rating_read_uses_owner_context_and_limits_recent_rows(self):
        settings = Settings(self.settings.supabase_url, self.secret, "test-db", ())
        viewer = AuthenticatedUser(self.user, None)
        rows = [{"media_type": "movie", "tmdb_id": 1, "title_name": "Liked film", "rating": 4.5}]

        with patch("app.social.user_connection") as connect:
            conn = connect.return_value.__enter__.return_value
            conn.execute.return_value.fetchall.return_value = rows
            result = rating_signals(viewer, settings)

        self.assertEqual(result, rows)
        self.assertEqual(connect.call_args.args, (settings.database_url, self.user))
        sql, params = conn.execute.call_args.args
        self.assertIn("where user_id = %s", sql)
        self.assertIn("order by updated_at desc, id desc", sql)
        self.assertIn("limit %s", sql)
        self.assertEqual(params, (self.user, MAX_RECENT_RATINGS))

    def test_old_reviews_exclude_titles_without_adding_ranking_seeds(self):
        ratings = [{"media_type": "movie", "tmdb_id": title_id, "rating": 3}
                   for title_id in range(100, 100 + MAX_RECENT_RATINGS)]
        library = FakeLibrary([], history_exclusions={("movie", 1), ("movie", 3)})
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: library
        requests = []

        def results(path, params, **_):
            requests.append(path)
            if path == "/trending/all/week":
                return {"results": discover_result([1], "movie")["results"] + discover_result([1], "tv")["results"]}
            if path == "/discover/movie":
                return discover_result([1, 3, 2, 2**63], "movie")
            return {"results": []}

        with (patch("app.recommendations.rating_signals", return_value=ratings),
              patch("app.recommendations.tmdb_get", side_effect=results)):
            response = self.client.get("/api/me/recommendations?limit=2", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["media_type"], item["id"]) for item in response.json()["items"]],
                         [("tv", 1), ("movie", 2)])
        self.assertCountEqual(requests, ["/trending/all/week", "/discover/movie", "/discover/tv"])
        self.assertEqual(library.checked, [{("movie", 1), ("tv", 1)}, {("movie", 2), ("movie", 3)}])

    def test_watched_titles_and_watchlist_seed_new_titles(self):
        for status, reason in (("watched", "viewing_history"), ("watchlist", "watchlist")):
            with self.subTest(status=status):
                library_rows = [{"media_type": "movie", "tmdb_id": 1, "status": status}]

                def results(path):
                    if path == "/movie/1/recommendations":
                        return discover_result([1, 2], "movie")
                    return {"results": []}

                body = self.run_with([], library_rows, results).json()
                self.assertEqual([(item["id"], item["reason_type"]) for item in body["items"]], [(2, reason)])

    def test_recent_episode_progress_promotes_related_shows_after_explicit_ratings(self):
        library_rows = [
            {"media_type": "tv", "tmdb_id": 1, "status": "watching", "updated_at": "2026-09-01",
             "recent_episode_at": "2026-11-28"},
            {"media_type": "tv", "tmdb_id": 2, "status": "watching", "updated_at": "2026-11-29"},
            {"media_type": "tv", "tmdb_id": 3, "status": "paused", "updated_at": "2026-11-29"},
            {"media_type": "tv", "tmdb_id": 4, "status": "completed", "updated_at": "2026-11-20"},
            {"media_type": "tv", "tmdb_id": 5, "status": "watching", "recent_episode_at": "2026-11-29"},
        ]
        ratings = [
            {"media_type": "tv", "tmdb_id": 5, "title_name": "Fine show", "rating": 3},
            {"media_type": "tv", "tmdb_id": 6, "title_name": "Favorite show", "rating": 5},
        ]
        requests = []

        def results(path):
            requests.append(path)
            if path == "/tv/1/recommendations":
                return discover_result([1, 11], "tv")
            if path == "/tv/6/recommendations":
                return discover_result([16], "tv")
            return {"results": []}

        with patch("app.recommendations.rating_signals", return_value=ratings):
            response = self.run_with([], library_rows, results, limit=2)

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason_type"]) for item in response.json()["items"]],
                         [(16, "high_rating"), (11, "viewing_history")])
        self.assertCountEqual([path for path in requests if path.endswith("/recommendations")],
                              ["/tv/6/recommendations", "/tv/1/recommendations"])

    def test_unfiltered_genre_page_two_precedes_generic_fallback(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"])
        saved = [{"media_type": "movie", "tmdb_id": 1}]
        app.dependency_overrides[library_store] = lambda: FakeLibrary(saved)

        for second_page_available in (True, False):
            with self.subTest(second_page_available=second_page_available):
                def results(path, params, **_):
                    if path == "/discover/movie":
                        self.assertEqual(params["with_genres"], 18)
                        if params.get("page") != 2:
                            return {**discover_result([1, 2], "movie"), "total_pages": 3}
                        if not second_page_available:
                            raise APIError(503, "catalog_unavailable", "Genre page temporarily unavailable")
                        page = discover_result([1, 2, 3, 4], "movie")
                        page["results"][2]["adult"] = True
                        return {**page, "total_pages": 3}
                    if path == "/trending/all/week":
                        return discover_result([5], "tv")
                    return {"results": []}

                with patch("app.recommendations.tmdb_get", side_effect=results) as tmdb:
                    response = self.client.get("/api/me/recommendations?limit=2", headers=self.headers())

                self.assertEqual(response.status_code, 200)
                items = response.json()["items"]
                expected = (4, "Drama") if second_page_available else (5, None)
                self.assertEqual([(item["id"], item["reason"]) for item in items], [(2, "Drama"), expected])
                self.assertEqual(tmdb.call_count, 3 if second_page_available else 4)
                self.assertEqual([call.args[1].get("page") for call in tmdb.call_args_list
                                  if call.args[0] == "/discover/movie"], [None, 2])

    def test_activity_without_title_matches_can_fall_back_to_a_related_genre(self):
        rating = {"media_type": "movie", "tmdb_id": 1, "title_name": "Niche favorite", "rating": 5}
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/movie/1":
                return {"genres": [{"id": 18, "name": "Drama"}]}
            if path == "/discover/movie":
                self.assertEqual(params["with_genres"], 18)
                return discover_result([1, 2], "movie")
            self.assertEqual(path, "/movie/1/recommendations")
            return {"results": []}

        with (patch("app.recommendations.rating_signals", return_value=[rating]),
              patch("app.recommendations.tmdb_get", side_effect=results)):
            response = self.client.get("/api/me/recommendations?limit=1", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]], [(2, "Niche favorite")])

    def test_related_genre_fallback_tries_an_alternate_genre_when_the_list_is_short(self):
        rating = {"media_type": "movie", "tmdb_id": 1, "title_name": "Rated science fiction drama", "rating": 5}
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([{"media_type": "movie", "tmdb_id": 2}])

        for first_genre, budget, limit, expected, searches in (
            ("excluded", MAX_TMDB_CALLS, 1, [(4, "high_rating")], [18, 878]),
            ("unavailable", MAX_TMDB_CALLS, 1, [(4, "high_rating")], [18, 878]),
            ("eligible", MAX_TMDB_CALLS, 1, [(3, "high_rating")], [18]),
            ("eligible", MAX_TMDB_CALLS, 2, [(3, "high_rating"), (4, "high_rating")], [18, 878]),
            ("eligible", 5, 2, [(3, "high_rating"), (5, None)], [18]),
            ("excluded", 5, 1, [(5, None)], [18]),
        ):
            with self.subTest(first_genre=first_genre, budget=budget, limit=limit):
                def results(path, params, **_):
                    if path == "/movie/1":
                        return {"genres": [{"id": True}, {"id": 18}, {"id": 18}, {"id": 878}, {"id": 27}]}
                    if path == "/discover/movie" and params["with_genres"] == 18:
                        if first_genre == "unavailable":
                            raise APIError(503, "catalog_unavailable", "First genre unavailable")
                        return discover_result([3] if first_genre == "eligible" else [1, 2], "movie")
                    if path == "/discover/movie":
                        self.assertEqual(params["with_genres"], 878)
                        return discover_result([2, 4], "movie")
                    if path == "/trending/all/week":
                        return discover_result([5], "movie")
                    return {"results": []}

                with (patch("app.recommendations.MAX_TMDB_CALLS", budget),
                      patch("app.recommendations.rating_signals", return_value=[rating]),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations", params={"limit": limit}, headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["id"], item["reason_type"]) for item in response.json()["items"]], expected)
                self.assertEqual([params["with_genres"] for path, params in (call.args for call in tmdb.call_args_list)
                                  if path == "/discover/movie"], searches)
                self.assertLessEqual(tmdb.call_count, budget)

    def test_related_genre_fallback_skips_an_alternate_already_covered_by_another_seed(self):
        ratings = [
            {"media_type": "movie", "tmdb_id": 1, "title_name": "First rating", "rating": 5},
            {"media_type": "movie", "tmdb_id": 2, "title_name": "Second rating", "rating": 4.5},
        ]
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/movie/1":
                return {"genres": [{"id": genre} for genre in (18, 878, 27)]}
            if path == "/movie/2":
                return {"genres": [{"id": 878}]}
            if path == "/discover/movie" and "with_genres" in params:
                return discover_result([{18: 3, 878: 4, 27: 5}[params["with_genres"]]], "movie")
            if path == "/trending/all/week":
                return discover_result([6], "movie")
            return {"results": []}

        with (patch("app.recommendations.rating_signals", return_value=ratings),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?limit=3", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]],
                         [(3, "First rating"), (4, "Second rating"), (5, "First rating")])
        self.assertCountEqual([params["with_genres"] for path, params in (call.args for call in tmdb.call_args_list)
                               if path == "/discover/movie"], [18, 878, 27])
        self.assertEqual(tmdb.call_count, 7)

    def test_related_genre_fallback_can_use_a_second_positive_signal(self):
        ratings = [
            {"media_type": "movie", "tmdb_id": 1, "title_name": "First rating", "rating": 5},
            {"media_type": "tv", "tmdb_id": 2, "title_name": "Second rating", "rating": 4.5},
        ]
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        for first_genre_available in (False, True):
            with self.subTest(first_genre_available=first_genre_available):
                def results(path, params, **_):
                    if path == "/movie/1":
                        return {"genres": [{"id": 18}]} if first_genre_available else {}
                    if path == "/tv/2":
                        return {"genres": [{"id": 35}]}
                    if path == "/discover/movie":
                        self.assertEqual(params["with_genres"], 18)
                        return discover_result([1], "movie")
                    if path == "/discover/tv":
                        self.assertEqual(params["with_genres"], 35)
                        return discover_result([2, 3], "tv")
                    if path == "/trending/all/week":
                        return discover_result([9], "movie")
                    return {"results": []}

                with (patch("app.recommendations.rating_signals", return_value=ratings),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations?limit=1", headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["id"], item["reason_type"], item["reason"]) for item in response.json()["items"]],
                                 [(3, "high_rating", "Second rating")])
                self.assertEqual(tmdb.call_count, 6 if first_genre_available else 5)

    def test_short_personalized_list_adds_related_genre_picks_before_trending(self):
        rating = {"media_type": "movie", "tmdb_id": 1, "title_name": "Rated film", "rating": 5}
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/movie/1/recommendations":
                return discover_result([2], "movie")
            if path == "/movie/1":
                return {"genres": [{"id": 35}]}
            if path == "/discover/movie":
                self.assertEqual(params["with_genres"], 35)
                return discover_result([1, 2, 3], "movie")
            if path == "/trending/all/week":
                return discover_result([2, 4, 5, 3], "movie")
            return {"results": []}

        with (patch("app.recommendations.rating_signals", return_value=[rating]),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?limit=3", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["basis"], "favorites")
        self.assertEqual([(item["id"], item["reason_type"], item["reason"]) for item in response.json()["items"]],
                         [(2, "high_rating", "Rated film"), (3, "high_rating", "Rated film"), (4, None, None)])
        self.assertEqual(tmdb.call_count, 6)

    def test_favorites_and_ratings_do_not_seed_the_same_title_twice(self):
        seed = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite", "genre_ids": []}
        rating = {"media_type": "movie", "tmdb_id": 1, "title_name": "Favorite", "rating": 5}
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params=None, **_):
            return discover_result([2], "movie") if path.endswith("/recommendations") else {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([seed], [])),
              patch("app.recommendations.rating_signals", return_value=[rating]),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            body = self.client.get("/api/me/recommendations", headers=self.headers()).json()
        self.assertEqual([(item["id"], item["reason_type"]) for item in body["items"]], [(2, "favorite_title")])
        self.assertEqual(sum(call.args[0] == "/movie/1/recommendations" for call in tmdb.call_args_list), 1)

    def test_old_low_rating_overrides_a_favorite_and_favorite_cap_keeps_strong_ratings(self):
        favorites = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Favorite {title_id}", "genre_ids": []}
                     for title_id in range(1, 6)]
        ratings = [{"media_type": "movie", "tmdb_id": 5, "title_name": "Top-rated favorite", "rating": 5}]
        ratings.extend({"media_type": "movie", "tmdb_id": title_id, "rating": 3}
                       for title_id in range(100, 100 + MAX_RECENT_RATINGS - 1))
        ratings.append({"media_type": "movie", "tmdb_id": 1, "title_name": "Old low rating", "rating": 1.5})
        requests = []

        def results(path):
            requests.append(path)
            if path == "/movie/1/recommendations":
                return discover_result([11], "movie")
            if path == "/movie/5/recommendations":
                return discover_result([15], "movie")
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=(favorites, [])),
              patch("app.recommendations.rating_signals", return_value=ratings)):
            response = self.run_with([], [], results, limit=1)

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason_type"]) for item in response.json()["items"]], [(15, "high_rating")])
        self.assertCountEqual([path for path in requests if path.endswith("/recommendations")],
                              [f"/movie/{title_id}/recommendations" for title_id in (2, 3, 4, 5)])

    def test_breaks_up_a_run_of_equally_relevant_matches_from_one_favorite(self):
        seeds = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Favorite {title_id}", "genre_ids": []}
                 for title_id in (1, 2)]

        def results(path):
            if path == "/movie/1/recommendations":
                return discover_result([10, 11, 12, 13], "movie")
            if path == "/movie/2/recommendations":
                data = discover_result([20], "movie")
                data["results"][0]["popularity"] = 10
                return data
            return {"results": []}

        with patch("app.recommendations.favorite_signals", return_value=(seeds, [])):
            body = self.run_with([], [], results).json()
        self.assertEqual([item["id"] for item in body["items"]], [10, 11, 20, 12, 13])

    def test_failed_subscription_lookup_is_distinct_from_verified_empty_results(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/discover/movie":
                raise APIError(503, "catalog_rate_limited", "busy")
            return {"results": []}

        with patch("app.recommendations.tmdb_get", side_effect=results):
            response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["error"], "recommendations_unavailable")

    def test_partial_provider_catalog_keeps_eligible_picks(self):
        service = "Example subscription"
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], [service])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params=None, **_):
            if path == "/watch/providers/movie":
                raise APIError(503, "catalog_rate_limited", "busy")
            if path == "/watch/providers/tv":
                return {"results": [{"provider_name": service, "provider_id": 123}]}
            self.assertEqual(params["with_watch_providers"], "123")
            return discover_result([2], "tv") if path.endswith("/tv") else {"results": []}

        with patch("app.recommendations.tmdb_get", side_effect=results):
            response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [2])

    def test_saved_services_resolve_case_whitespace_and_known_aliases(self):
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        for services, expected_ids, catalog_calls in ((["  HBO   MAX "], "384|1899", 0),
                                                     (["hbo max", "Example Streaming"], "123|384|456|1899", 2)):
            with self.subTest(services=services):
                app.dependency_overrides[preference_store] = lambda: FakePreferences([], services)

                def results(path, params, **_):
                    if path.startswith("/watch/providers/"):
                        self.assertEqual(params, {"watch_region": "US"})
                        if path.endswith("/movie"):
                            return {"results": [{"provider_id": 123, "provider_name": "EXAMPLE  STREAMING"},
                                                {"provider_id": 999, "provider_name": "Max"},
                                                {"provider_id": True, "provider_name": "Example Streaming"}]}
                        return {"results": [{"provider_id": 456, "provider_name": "Example streaming"},
                                            {"provider_id": 789, "provider_name": "Example Streaming Plus"}]}
                    self.assertEqual((params["with_watch_providers"], params["watch_region"],
                                      params["with_watch_monetization_types"]), (expected_ids, "US", "flatrate"))
                    return discover_result([7], "tv") if path == "/discover/tv" else {"results": []}

                with patch("app.recommendations.tmdb_get", side_effect=results) as tmdb:
                    response = self.client.get("/api/me/recommendations?streaming_only=true&limit=1", headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], [7])
                self.assertEqual(sum(call.args[0].startswith("/watch/providers/") for call in tmdb.call_args_list), catalog_calls)

    def test_favorite_titles_infer_genres_and_rank_shared_interests(self):
        titles = [
            {"media_type": "movie", "tmdb_id": 1, "name": "First favorite", "genre_ids": [18]},
            {"media_type": "movie", "tmdb_id": 4, "name": "Second favorite", "genre_ids": [35]},
        ]

        def results(path, params=None, **_):
            if path != "/discover/movie":
                return {}
            ids = [1, 2, 3] if params.get("with_genres") == 18 else [3]
            items = discover_result(ids, "movie")["results"]
            items[-1]["genre_ids"] = [18, 35]
            return {"results": items}

        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        with (patch("app.recommendations.favorite_signals", return_value=(titles, [])),
              patch("app.recommendations.tmdb_get", side_effect=results)):
            body = self.client.get("/api/me/recommendations", headers=self.headers()).json()
        self.assertEqual(body["basis"], "favorites")
        self.assertEqual([item["id"] for item in body["items"]], [3, 2])
        self.assertIn(body["items"][0]["reason"], {"First favorite", "Second favorite"})

    def test_shared_genres_do_not_outweigh_direct_matches_when_favorites_overlap(self):
        common_genres = [18, 35, 80, 53]
        favorites = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Favorite {title_id}", "genre_ids": common_genres}
                     for title_id in (1, 2, 3)]
        person = {"id": 9, "name": "Favorite actor"}
        weak_credit = discover_result([50], "movie")["results"][0]
        weak_credit.update(genre_ids=common_genres, popularity=200)
        direct_matches = {1: [40, 60], 2: [60], 3: []}
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/person/9/combined_credits":
                return {"cast": [weak_credit]}
            append = (params or {}).get("append_to_response")
            if append == "recommendations,release_dates" or path.endswith("/recommendations"):
                seed_id = int(path.split("/")[2])
                page = discover_result(direct_matches[seed_id], "movie")
                if append:
                    return {"recommendations": page, "release_dates": {"results": []}}
                return page
            if append == "watch/providers,release_dates":
                return {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                        "release_dates": {"results": []}}
            return {"results": []}

        for streaming_only in (False, True):
            with self.subTest(streaming_only=streaming_only):
                app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
                with (patch("app.recommendations.favorite_signals", return_value=(favorites, [person])),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations",
                                               params={"limit": 3, "streaming_only": streaming_only},
                                               headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], [60, 40, 50])
                self.assertLessEqual(tmdb.call_count, MAX_TMDB_CALLS)

    def test_direct_title_matches_win_score_ties_in_ranking_and_streaming_checks(self):
        common_genres = [18, 35, 80, 53, 9648]
        favorite = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite film", "genre_ids": common_genres}
        person = {"id": 9, "name": "Favorite actor"}
        credits = discover_result(range(20, 25), "movie")["results"]
        for item in credits:
            item.update(genre_ids=common_genres, popularity=200)
        related = discover_result([10], "movie")
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if path == "/person/9/combined_credits":
                return {"cast": credits}
            if path == "/movie/1/recommendations":
                return related
            if path == "/movie/1":
                return {"recommendations": related, "release_dates": {"results": []}}
            if (params or {}).get("append_to_response") == "watch/providers,release_dates":
                return {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                        "release_dates": {"results": []}}
            return {"results": []}

        for streaming_only in (False, True):
            with (self.subTest(streaming_only=streaming_only),
                  patch("app.recommendations.MAX_TMDB_CALLS", 9 if streaming_only else MAX_TMDB_CALLS),
                  patch("app.recommendations.favorite_signals", return_value=([favorite], [person])),
                  patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                response = self.client.get("/api/me/recommendations", headers=self.headers(),
                                           params={"limit": 1, "streaming_only": streaming_only})

                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["id"], item["reason_type"]) for item in response.json()["items"]],
                                 [(10, "favorite_title")])
                if streaming_only:
                    checks = [path for path, params in (call.args for call in tmdb.call_args_list)
                              if (params or {}).get("append_to_response") == "watch/providers,release_dates"]
                    self.assertIn("/movie/10", checks)
                    self.assertEqual(len(checks), 4)
                    self.assertLessEqual(tmdb.call_count, 9)

    def test_direct_matches_win_equal_weight_explanations_over_inferred_genres(self):
        favorite = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite film", "genre_ids": [18, 35]}
        library = [{"media_type": "movie", "tmdb_id": 2, "status": "watchlist"}]
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary(library)

        def results(path, params, **_):
            if path == "/movie/2/recommendations":
                return discover_result([12], "movie")
            if path == "/discover/movie" and params["with_genres"] == 18:
                page = discover_result([11, 12], "movie")
                page["results"][0]["genre_ids"] = [18]
                page["results"][1]["genre_ids"] = [18, 35]
                return page
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([favorite], [])),
              patch("app.recommendations.tmdb_get", side_effect=results)):
            response = self.client.get("/api/me/recommendations?limit=2", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason_type"], item["reason"]) for item in response.json()["items"]],
                         [(12, "watchlist", None), (11, "genre", "Drama")])

    def test_title_matches_consider_each_favorites_audience(self):
        shows = [
            {"id": 2, "name": "Arthur", "genre_ids": [16, 35, 10762], "popularity": 999},
            {"id": 3, "name": "Teen Titans Go!", "genre_ids": [16, 35], "popularity": 998},
            {"id": 4, "name": "American Dad!", "genre_ids": [16, 35], "popularity": 9},
            {"id": 5, "name": "South Park", "genre_ids": [16, 35], "popularity": 8},
            {"id": 6, "name": "Unrated animation", "genre_ids": [16, 35], "popularity": 99},
        ]
        mature = {"media_type": "tv", "tmdb_id": 1, "name": "Family Guy", "genre_ids": [16, 35]}
        kids = {"media_type": "tv", "tmdb_id": 7, "name": "Bluey", "genre_ids": [16, 10762]}
        ratings = {1: "TV-14", 3: "TV-Y7", 4: "TV-14", 5: "TV-MA", 7: "TV-Y"}

        def results(path):
            if path.endswith("/content_ratings"):
                title_id = int(path.split("/")[2])
                if title_id == 6:
                    raise APIError(503, "catalog_unavailable", "busy")
                return {"results": [{"iso_3166_1": "US", "rating": ratings.get(title_id)}]}
            if path == "/discover/tv":
                return {"results": []}
            if path.endswith("/7/recommendations"):
                return {"results": shows[:2]}
            return {"results": shows}

        for seeds, expected in [([mature], [4, 5, 6, 2, 3]), ([kids], [2, 3]),
                                ([mature, kids], [2, 4, 5, 3, 6])]:
            with self.subTest(seeds=seeds), patch("app.recommendations.favorite_signals", return_value=(seeds, [])):
                body = self.run_with([], [], results).json()
                self.assertEqual([item["id"] for item in body["items"]], expected)
                self.assertEqual(body["basis"], "favorites")
                self.assertEqual(body["items"][0]["reason"], seeds[-1]["name"])
                if seeds == [mature]:
                    self.assertTrue(all(item["reason"] is None for item in body["items"] if item["id"] in {2, 3}))
                if seeds == [mature, kids]:
                    reasons = {item["id"]: item["reason"] for item in body["items"]}
                    self.assertEqual(reasons, {2: "Bluey", 3: "Bluey", 4: "Family Guy", 5: "Family Guy", 6: "Family Guy"})

    def test_uses_the_last_audience_slots_for_an_active_seed_and_its_candidate(self):
        seeds = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Favorite {title_id}", "genre_ids": []}
                 for title_id in (1, 2, 3)]
        calls = []

        def results(path):
            calls.append(path)
            if path == "/movie/3/recommendations":
                return discover_result([10, 11], "movie")
            if path.endswith("/release_dates"):
                rating = "R" if path == "/movie/10/release_dates" else "G"
                return {"results": [{"iso_3166_1": "US", "release_dates": [{"certification": rating}]}]}
            return {"results": []}

        with (patch("app.recommendations.MAX_TMDB_CALLS", 5),
              patch("app.recommendations.favorite_signals", return_value=(seeds, []))):
            response = self.run_with([], [], results, limit=2)

        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [11, 10])
        self.assertEqual({path for path in calls if path.endswith("/release_dates")},
                         {"/movie/3/release_dates", "/movie/10/release_dates"})
        self.assertEqual(len(calls), 5)

    def test_audience_budget_checks_top_picks_before_secondary_seeds(self):
        seeds = [
            {"media_type": "movie", "tmdb_id": 1, "name": "Main favorite", "genre_ids": [18]},
            {"media_type": "movie", "tmdb_id": 2, "name": "Secondary favorite", "genre_ids": [35]},
        ]
        certifications = {"/movie/1/release_dates": "R", "/movie/10/release_dates": "R", "/movie/11/release_dates": "G"}
        metadata_calls = []

        def results(path):
            if path == "/movie/1/recommendations":
                page = discover_result([10, 11, 12], "movie")
                for index, item in enumerate(page["results"]):
                    item["genre_ids"] = [18] if index else [18, 35]
                return page
            if path.endswith("/release_dates"):
                metadata_calls.append(path)
                rating = certifications.get(path)
                if rating:
                    return {"results": [{"iso_3166_1": "US", "release_dates": [{"certification": rating}]}]}
            return {"results": []}

        with (patch("app.recommendations.MAX_TMDB_CALLS", 7),
              patch("app.recommendations.favorite_signals", return_value=(seeds, []))):
            response = self.run_with([], [], results, limit=2)

        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [10, 12])
        self.assertCountEqual(metadata_calls, certifications)

    def test_sparse_title_matches_refill_before_audience_enrichment(self):
        seeds = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Favorite {title_id}", "genre_ids": []}
                 for title_id in (1, 2, 3)]
        for trending_available in (True, False):
            with self.subTest(trending_available=trending_available):
                calls = []

                def results(path):
                    calls.append(path)
                    if path == "/movie/3/recommendations":
                        return discover_result([10], "movie")
                    if path == "/trending/all/week" and trending_available:
                        return discover_result([11, 12], "movie")
                    if path == "/discover/movie":
                        return discover_result([11, 12], "movie")
                    return {"results": []}

                with (patch("app.recommendations.MAX_TMDB_CALLS", 5),
                      patch("app.recommendations.favorite_signals", return_value=(seeds, []))):
                    response = self.run_with([], [], results, limit=3)

                self.assertEqual(response.status_code, 200)
                body = response.json()
                self.assertEqual(body["basis"], "favorites")
                self.assertEqual([(item["id"], item["reason"]) for item in body["items"]],
                                 [(10, "Favorite 3"), (11, None), (12, None)])
                self.assertEqual(len(calls), 5)
                expected = "/movie/3/release_dates" if trending_available else "/discover/movie"
                self.assertEqual(calls[-2:], ["/trending/all/week", expected])

    def test_title_provider_filter_checks_direct_matches_outside_discover_pages(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite", "genre_ids": [16]}

        def results(path, params=None, **_):
            if path == "/tv/1":
                self.assertEqual(params["append_to_response"], "recommendations,content_ratings")
                return {"recommendations": discover_result([2, 3, 4], "tv"), "content_ratings": {"results": []}}
            if path == "/tv/2":
                self.assertEqual(params["append_to_response"], "watch/providers,content_ratings")
                return {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}}}
            if path == "/tv/3":
                raise APIError(503, "catalog_unavailable", "busy")
            if path == "/tv/4":
                return {"watch/providers": {"results": {"US": {"rent": [{"provider_id": 8}]}}}}
            if path == "/discover/tv" and params["vote_count.gte"] == 10:
                return discover_result([4, 5], "tv")
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([seed], [])),
              patch("app.recommendations.tmdb_get", side_effect=results)):
            response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]], [(2, "Favorite"), (5, None)])

    def test_missing_appended_data_can_use_standalone_lookups(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite", "genre_ids": [16]}
        child_rating = {"results": [{"iso_3166_1": "US", "rating": "TV-Y"}]}

        def results(path, params=None, **_):
            if path in ("/tv/1", "/tv/2"):
                return {"content_ratings": child_rating}
            if path == "/tv/1/recommendations":
                return discover_result([2], "tv")
            if path == "/tv/2/watch/providers":
                return {"results": {"US": {"flatrate": [{"provider_id": 8}]}}}
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([seed], [])),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=1", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]], [(2, "Favorite")])
        paths = [call.args[0] for call in tmdb.call_args_list]
        self.assertIn("/tv/1/recommendations", paths)
        self.assertIn("/tv/2/watch/providers", paths)
        self.assertFalse(any(path.endswith("/content_ratings") for path in paths))

    def test_failed_combined_lookups_use_standalone_endpoints_only_for_upstream_errors(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite show", "genre_ids": [16]}

        for error, expected in (("catalog_upstream_error", (2, "Favorite show")), ("catalog_rate_limited", (4, None))):
            with self.subTest(error=error):
                def results(path, params, **_):
                    if path in ("/tv/1", "/tv/2"):
                        raise APIError(502 if error == "catalog_upstream_error" else 503, error, "Combined lookup failed")
                    if path == "/tv/1/recommendations":
                        return discover_result([2], "tv")
                    if path == "/tv/2/watch/providers":
                        return {"results": {"US": {"flatrate": [{"provider_id": 8}]}}}
                    if path == "/discover/tv" and "with_genres" not in params:
                        return discover_result([4], "tv")
                    return {"results": []}

                with (patch("app.recommendations.favorite_signals", return_value=([seed], [])),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations?streaming_only=true&limit=1",
                                               headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["id"], item["reason"]) for item in response.json()["items"]], [expected])
                paths = [call.args[0] for call in tmdb.call_args_list]
                for path in ("/tv/1/recommendations", "/tv/2/watch/providers"):
                    self.assertEqual(paths.count(path), int(error == "catalog_upstream_error"))
                self.assertLessEqual(tmdb.call_count, MAX_TMDB_CALLS)

    def test_people_signals_include_cast_directors_and_creators(self):
        people = [{"id": person_id, "name": "Favorite person"} for person_id in range(1, 8)]
        credits = discover_result([1, 2, 3], "movie")["results"] + discover_result([4], "tv")["results"]
        credits[1]["job"] = "Director"
        credits[2]["job"] = "Producer"
        credits[3]["job"] = "Created By"
        calls = []

        def results(path):
            calls.append(path)
            return {"cast": credits[:1], "crew": credits[1:]}

        with patch("app.recommendations.favorite_signals", return_value=([], people)):
            body = self.run_with([], [], results, limit=3).json()
        self.assertEqual(body["basis"], "favorites")
        self.assertEqual([item["id"] for item in body["items"]], [1, 4, 2])
        self.assertEqual(body["items"][0]["reason"], "Favorite person")
        self.assertEqual(set(calls), {f"/person/{person_id}/combined_credits" for person_id in range(1, 4)})

    def test_long_filmography_leaves_room_for_a_genre_pick(self):
        person = {"id": 1, "name": "Favorite actor"}

        def results(path, params=None, **_):
            if path == "/person/1/combined_credits":
                films = discover_result(range(1, 10), "movie")["results"]
                if streaming_only:
                    for film in films:
                        film["belongs_to_collection"] = {"id": film["id"]}
                return {"cast": films}
            if path == "/discover/movie":
                return discover_result(range(1, 10), "movie")
            self.assertEqual(path, "/discover/tv")
            return discover_result([90], "tv")

        for streaming_only in (False, True):
            with self.subTest(streaming_only=streaming_only):
                services = ["Netflix"] if streaming_only else []
                app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], services)
                app.dependency_overrides[library_store] = lambda: FakeLibrary([])
                with (patch("app.recommendations.favorite_signals", return_value=([], [person])),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations", headers=self.headers(),
                                               params={"limit": 4, "streaming_only": streaming_only})

                self.assertEqual(response.status_code, 200)
                self.assertEqual([(item["id"], item["reason_type"], item["reason"])
                                  for item in response.json()["items"]],
                                 [(1, "favorite_person", "Favorite actor"), (2, "favorite_person", "Favorite actor"),
                                  (90, "genre", "Drama"), (3, "favorite_person", "Favorite actor")])
                self.assertEqual(tmdb.call_count, 3)

    def test_person_credits_never_bypass_streaming_availability(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params=None, **_):
            if path.startswith("/person/"):
                return {"cast": discover_result([1, 2, 3], "movie")["results"]}
            if path.endswith("/watch/providers"):
                category = "flatrate" if path == "/movie/3/watch/providers" else "rent"
                return {"results": {"US": {category: [{"provider_id": 8}]}}}
            self.assertEqual(params["with_watch_providers"], "8")
            return discover_result([2], "movie") if path.endswith("/movie") else {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([], [{"id": 1, "name": "Favorite person"}])),
              patch("app.recommendations.tmdb_get", side_effect=results)):
            body = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers()).json()
        self.assertEqual([(item["id"], item["reason"]) for item in body["items"]],
                         [(2, "Favorite person"), (3, "Favorite person")])

    def test_people_lookup_failure_falls_back_to_popular(self):
        def results(path):
            if path.startswith("/person/"):
                raise APIError(503, "catalog_unavailable", "busy")
            return discover_result([3], "movie")

        with patch("app.recommendations.favorite_signals", return_value=([], [{"id": 1, "name": "Favorite person"}])):
            body = self.run_with([], [], results).json()
        self.assertEqual(body["basis"], "popular")
        self.assertEqual([item["id"] for item in body["items"]], [3])

    def test_limit_and_auth(self):
        results = lambda path: discover_result(list(range(1, 21)), "movie")
        body = self.run_with(["Comedy"], [], results).json()
        self.assertEqual(len(body["items"]), 12)
        self.assertEqual(self.client.get("/api/me/recommendations").status_code, 401)


    def test_genre_requests_are_capped(self):
        import threading
        calls = []
        lock = threading.Lock()

        def results(path):
            with lock:
                calls.append(path)
            return discover_result([1, 2], "movie")

        genres = ["Action", "Animation", "Comedy", "Documentary", "Drama", "Fantasy",
                  "Horror", "Romance", "Science Fiction", "Thriller"]
        response = self.run_with(genres, [], results, limit=2)
        self.assertEqual(response.status_code, 200)
        discover_calls = [path for path in calls if path.startswith("/discover/")]
        self.assertLessEqual(len(discover_calls), MAX_DISCOVER_PAGES)
        self.assertGreater(len(discover_calls), 1)

    def test_large_genre_selection_retains_movie_and_tv_preferences_with_a_favorite(self):
        genres = ["Action", "Comedy", "Drama", "Horror", "Kids", "Western"]
        favorite = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite", "genre_ids": [18, 99, 878, 10751]}
        app.dependency_overrides[preference_store] = lambda: FakePreferences(genres)
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def results(path, params, **_):
            if not path.startswith("/discover/"):
                return {"results": []}
            media_type = path.rsplit("/", 1)[1]
            genre_id = 27 if media_type == "movie" else 10762
            if str(genre_id) not in str(params["with_genres"]).split("|"):
                return {"results": []}
            payload = discover_result([2], media_type)
            payload["results"][0]["genre_ids"] = [genre_id]
            return payload

        with (patch("app.recommendations.favorite_signals", return_value=([favorite], [])),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?limit=2", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["media_type"], item["reason"]) for item in response.json()["items"]],
                         [("movie", "Horror"), ("tv", "Kids")])
        groups = {"movie": [], "tv": []}
        for path, params in (call.args for call in tmdb.call_args_list if call.args[0].startswith("/discover/")):
            groups[path.rsplit("/", 1)[1]].extend(map(int, str(params["with_genres"]).split("|")))
        self.assertCountEqual(groups["movie"], [28, 35, 18, 27, 37, 99, 878, 10751])
        self.assertCountEqual(groups["tv"], [10759, 35, 18, 10762, 37])
        self.assertLessEqual(sum(call.args[0].startswith("/discover/") for call in tmdb.call_args_list),
                             MAX_DISCOVER_PAGES)

    def test_genre_requests_run_concurrently(self):
        import threading
        state = {"active": 0, "peak": 0}
        lock = threading.Lock()

        def results(path):
            with lock:
                state["active"] += 1
                state["peak"] = max(state["peak"], state["active"])
            time.sleep(0.05)
            with lock:
                state["active"] -= 1
            return discover_result([1, 2], "movie")

        response = self.run_with(["Drama", "Comedy"], [], results)
        self.assertEqual(response.status_code, 200)
        self.assertGreater(state["peak"], 1)

    def test_duplicate_genre_pages_are_fetched_once(self):
        import threading
        calls = []
        lock = threading.Lock()

        def results(path):
            with lock:
                calls.append(path)
            return discover_result([1], "tv")

        # Fantasy and Science Fiction share one TV genre id (10765).
        self.run_with(["Fantasy", "Science Fiction"], [], results, limit=1)
        self.assertEqual(sorted(calls), ["/discover/movie", "/discover/movie", "/discover/tv"])

    def test_a_failed_genre_page_does_not_fail_the_request(self):
        def results(path, params=None, **_):
            raise APIError(503, "catalog_rate_limited", "busy")

        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        with patch("app.recommendations.tmdb_get", side_effect=results):
            response = self.client.get("/api/me/recommendations", headers=self.headers())
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["error"], "recommendations_unavailable")

    def test_one_budget_includes_provider_resolution_and_candidate_lookups(self):
        service = "Example subscription"
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Comedy", "Mystery", "Western"], [service])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seeds = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Seed {title_id}", "genre_ids": [18]}
                 for title_id in range(1, 4)]
        people = [{"id": person_id, "name": f"Person {person_id}"} for person_id in range(1, 4)]

        def results(path, params=None, *, timeout, **_):
            self.assertGreater(timeout, 0)
            if path.startswith("/watch/providers/"):
                return {"results": [{"provider_name": service, "provider_id": 123}]}
            append = (params or {}).get("append_to_response")
            if append == "recommendations,release_dates":
                seed = int(path.split("/")[2])
                return {"recommendations": discover_result(range(10 * seed, 10 * seed + 8), "movie"),
                        "release_dates": {"results": []}}
            if append == "watch/providers,release_dates":
                return {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 123}]}}},
                        "release_dates": {"results": []}}
            if path == "/discover/movie":
                return discover_result([100], "movie")
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=(seeds, people)),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        queries = [(path, tuple(sorted((params or {}).items()))) for path, params in (c.args for c in tmdb.call_args_list)]
        self.assertEqual(len(queries), MAX_TMDB_CALLS)
        self.assertEqual(len(queries), len(set(queries)))
        self.assertIn(("/watch/providers/movie", (("watch_region", "US"),)), queries)
        checked_ids = {int(path.split("/")[2]) for path, params in queries
                       if dict(params).get("append_to_response") == "watch/providers,release_dates"}
        self.assertEqual(len(checked_ids), 6)
        self.assertEqual({item["id"] for item in response.json()["items"]}, checked_ids | {100})

    def test_streaming_ranks_activity_genres_from_title_details_without_another_lookup(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([
            {"media_type": "movie", "tmdb_id": 2, "status": "watched"}
        ])
        rating = {"media_type": "movie", "tmdb_id": 1, "title_name": "Rated sci-fi movie", "rating": 5}

        def results(path, params, **_):
            if path in ("/movie/1", "/movie/2"):
                self.assertEqual(params["append_to_response"], "recommendations,release_dates")
                genre = 878 if path == "/movie/1" else 9648
                return {"genres": [{"id": genre}, {"id": genre}, {"id": None}],
                        "recommendations": {"results": []}, "release_dates": {"results": []}}
            if path == "/discover/movie":
                row_data = discover_result([1, 2, 3, 4, 5], "movie")
                for row, genre in zip(row_data["results"], (878, 9648, 35, 878, 9648)):
                    row["genre_ids"] = [genre]
                return row_data
            self.assertEqual(path, "/discover/tv")
            rows = discover_result([6], "tv")
            rows["results"][0]["genre_ids"] = [9648]
            return rows

        with (patch("app.recommendations.rating_signals", return_value=[rating]),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=2", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason_type"]) for item in response.json()["items"]],
                         [(4, "high_rating"), (5, "viewing_history")])
        self.assertEqual(tmdb.call_count, 4)

    def test_streaming_scores_audience_matches_when_all_lookup_slots_are_used(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Comedy", "Mystery", "Western"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seeds = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Seed {title_id}", "genre_ids": [18]}
                 for title_id in range(1, 4)]
        people = [{"id": person_id, "name": f"Person {person_id}"} for person_id in range(1, 4)]

        def release_dates(certification):
            return {"results": [{"iso_3166_1": "US", "release_dates": [{"certification": certification}]}]}

        def results(path, params, **_):
            append = (params or {}).get("append_to_response")
            if append == "recommendations,release_dates":
                seed = int(path.split("/")[2])
                return {"recommendations": discover_result(range(10 * seed, 10 * seed + 8), "movie"),
                        "release_dates": release_dates("G")}
            if append == "watch/providers,release_dates":
                return {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                        "release_dates": release_dates("R" if path == "/movie/10" else "G")}
            if path == "/discover/movie" and "with_genres" in params:
                self.assertEqual(params["with_genres"], "18|35|37|9648")
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=(seeds, people)),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        items = response.json()["items"]
        self.assertEqual(len(items), 9)
        self.assertEqual(items[-1]["id"], 10)
        self.assertIsNone(items[-1]["reason"])
        self.assertEqual(next(item["reason"] for item in items if item["id"] == 11), "Seed 1")
        self.assertEqual(tmdb.call_count, MAX_TMDB_CALLS)
        self.assertFalse(any(call.args[0].endswith("/release_dates") for call in tmdb.call_args_list))

    def test_first_streaming_checks_use_known_genres_and_favorite_credits(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite film", "genre_ids": []}
        people = [{"id": person_id, "name": f"Person {person_id}"} for person_id in (1, 2, 3)]

        def results(path, params, **_):
            append = (params or {}).get("append_to_response")
            if append == "recommendations,release_dates":
                page = discover_result(range(10, 18), "movie")
                for item in page["results"]:
                    item["genre_ids"] = [18] if item["id"] in (12, 13, 14) else [35]
                return {"recommendations": page, "release_dates": {"results": []}}
            if path == "/person/1/combined_credits":
                return {"cast": discover_result([14], "movie")["results"]}
            if append == "watch/providers,release_dates":
                available = "flatrate" if path in ("/movie/12", "/movie/14") else "rent"
                return {"watch/providers": {"results": {"US": {available: [{"provider_id": 8}]}}},
                        "release_dates": {"results": []}}
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([seed], people)),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=2", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [14, 12])
        queries = [call.args for call in tmdb.call_args_list]
        checked = [path for path, params in queries if (params or {}).get("append_to_response") == "watch/providers,release_dates"]
        self.assertCountEqual(checked[:2], ["/movie/14", "/movie/12"])
        self.assertEqual([path for path, _ in queries if path.startswith("/person/")], ["/person/1/combined_credits"])
        self.assertLessEqual(len(queries), MAX_TMDB_CALLS)
        self.assertEqual([call.args[0] for call in tmdb.call_args_list if call.args[0].startswith("/person/")],
                         ["/person/1/combined_credits"])

    def test_streaming_checks_other_favorite_people_when_leading_title_matches_are_rent_only(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        favorite = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite title", "genre_ids": []}
        people = [{"id": person_id, "name": f"Person {person_id}"} for person_id in range(1, 4)]

        def results(path, params, **_):
            append = (params or {}).get("append_to_response")
            if append == "recommendations,release_dates":
                return {"recommendations": discover_result(range(10, 18), "movie"), "release_dates": {"results": []}}
            if append == "watch/providers,release_dates":
                return {"watch/providers": {"results": {"US": {"rent": [{"provider_id": 8}]}}},
                        "release_dates": {"results": []}}
            if path in ("/person/2/combined_credits", "/person/3/combined_credits"):
                title_id = 28 + int(path.split("/")[2])
                return {"cast": discover_result([title_id], "movie")["results"]}
            if path.endswith("/watch/providers"):
                return {"results": {"US": {"flatrate": [{"provider_id": 8}]}}}
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([favorite], people)),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=2", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["id"], item["reason_type"]) for item in response.json()["items"]],
                         [(30, "favorite_person"), (31, "favorite_person")])
        self.assertLessEqual(tmdb.call_count, MAX_TMDB_CALLS)

    def test_streaming_checks_strong_taste_matches_before_multiple_weaker_matches(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Comedy", "Mystery", "Western"], ["Netflix"])
        library = [{"media_type": "movie", "tmdb_id": title_id, "status": "watchlist"} for title_id in (2, 3)]
        app.dependency_overrides[library_store] = lambda: FakeLibrary(library)
        favorite = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite", "genre_ids": [18]}
        people = [{"id": person_id, "name": f"Person {person_id}"} for person_id in range(1, 4)]

        def results(path, params, **_):
            append = (params or {}).get("append_to_response")
            if append == "recommendations,release_dates":
                if path == "/movie/1":
                    related = discover_result(range(100, 108), "movie")
                    for item in related["results"]:
                        item["popularity"] -= 80
                else:
                    related = discover_result(range(200, 208), "movie")
                return {"recommendations": related, "release_dates": {"results": []}}
            if append == "watch/providers,release_dates":
                return {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                        "release_dates": {"results": []}}
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([favorite], people)),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        items = response.json()["items"]
        self.assertEqual([item["id"] for item in items], list(range(100, 107)))
        self.assertTrue(all(item["reason_type"] == "favorite_title" for item in items))
        self.assertEqual(tmdb.call_count, MAX_TMDB_CALLS)

    def test_streaming_can_space_equally_scored_movies_from_the_same_collection(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seeds = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Favorite {title_id}", "genre_ids": []}
                 for title_id in (1, 2)]

        def results(path, params, **_):
            append = (params or {}).get("append_to_response")
            if append == "recommendations,release_dates":
                first = int(path.split("/")[-1]) * 10
                return {"recommendations": discover_result([first, first + 1], "movie"), "release_dates": {"results": []}}
            if append == "watch/providers,release_dates":
                return {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                        "release_dates": {"results": []}, "belongs_to_collection": {"id": 2 if path == "/movie/21" else 1}}
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=(seeds, [])),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=4", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [10, 20, 21, 11])
        self.assertEqual(tmdb.call_count, 8)

    def test_warm_streaming_request_can_fill_more_picks_within_the_upstream_budget(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Comedy", "Mystery", "Western"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seeds = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Seed {title_id}", "genre_ids": [18]}
                 for title_id in range(1, 4)]
        people = [{"id": person_id, "name": f"Person {person_id}"} for person_id in range(1, 4)]
        requests = []

        def upstream(request):
            requests.append(request.url)
            append = request.url.params.get("append_to_response")
            if append == "recommendations,release_dates":
                first = int(request.url.path.split("/")[-1]) * 10
                data = {"recommendations": discover_result(range(first, first + 8), "movie"),
                        "release_dates": {"results": []}}
            elif append == "watch/providers,release_dates":
                data = {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                        "release_dates": {"results": []}}
            else:
                data = {"results": []}
            return httpx.Response(200, json=data)

        clear_tmdb_cache()
        self.addCleanup(clear_tmdb_cache)
        route = "/api/me/recommendations?streaming_only=true"
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(upstream)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client),
              patch("app.recommendations.favorite_signals", return_value=(seeds, people)),
              self.assertLogs("uvicorn.error.odinstream.recommendations", level="INFO") as logs):
            cold = self.client.get(route, headers=self.headers())
            cold_requests = len(requests)
            warm = self.client.get(route, headers=self.headers())
            warm_requests = len(requests) - cold_requests
            repeat = self.client.get(route, headers=self.headers())
            repeat_requests = len(requests) - cold_requests - warm_requests

        self.assertEqual((cold.status_code, warm.status_code, repeat.status_code), (200, 200, 200))
        self.assertEqual(len(cold.json()["items"]), 9)
        self.assertEqual([item["id"] for item in warm.json()["items"]], [10, 20, 30, 11, 21, 31, 12, 22, 32, 13, 23, 33])
        self.assertEqual(repeat.json(), warm.json())
        self.assertEqual(cold_requests, MAX_TMDB_CALLS)
        self.assertEqual(warm_requests, 8)
        self.assertEqual(repeat_requests, 0)
        self.assertIn(f"upstream_requests={cold_requests} cache_hits=0", logs.output[0])
        self.assertIn("requested=12 result_count=9", logs.output[0])
        self.assertIn(f"upstream_requests={warm_requests}", logs.output[1])
        self.assertRegex(logs.output[1], r"cache_hits=[1-9][0-9]*")
        self.assertIn("requested=12 result_count=12", logs.output[1])
        self.assertIn("upstream_requests=0", logs.output[2])
        for line in logs.output:
            self.assertNotIn(self.user, line)
            self.assertNotIn("fixture-token", line)
            self.assertNotIn("Netflix", line)

    def test_streaming_checks_credits_that_can_reach_the_requested_list(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        person = {"id": 1, "name": "Favorite actor"}

        for drama_credits, rental_only, limit, expected, checked in (
            (set(), set(), 3, [1, 2, 3], []),
            ({20}, set(), 3, [20, 1, 2], [20]),
            ({20}, {20}, 3, [1, 2, 3], [20]),
            ({20, 21}, {20}, 1, [21], [20, 21]),
        ):
            with self.subTest(drama_credits=drama_credits, rental_only=rental_only, limit=limit):
                credits = discover_result(range(20, 28), "movie")["results"]
                for item in credits:
                    title_id = item["id"]
                    item.update(genre_ids=[18 if title_id in drama_credits else 35], popularity=50 - title_id)

                def results(path, params, **_):
                    if path == "/person/1/combined_credits":
                        return {"cast": credits}
                    if path == "/discover/movie":
                        return discover_result([1, 2, 3], "movie")
                    if path.endswith("/watch/providers"):
                        title_id = int(path.split("/")[2])
                        offer = "rent" if title_id in rental_only else "flatrate"
                        return {"results": {"US": {offer: [{"provider_id": 8}]}}}
                    return {"results": []}

                with (patch("app.recommendations.favorite_signals", return_value=([], [person])),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations", headers=self.headers(),
                                               params={"streaming_only": True, "limit": limit})

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], expected)
                self.assertEqual([call.args[0] for call in tmdb.call_args_list
                                  if call.args[0].endswith("/watch/providers")],
                                 [f"/movie/{title_id}/watch/providers" for title_id in checked])

    def test_streaming_reuses_title_provider_data_across_viewers_and_lookup_types(self):
        people = [{"id": 1, "name": "Favorite person"}]
        seed = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite film", "genre_ids": []}
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        requests = []

        def upstream(request):
            path = request.url.path.removeprefix("/3")
            append = request.url.params.get("append_to_response")
            requests.append((path, append))
            providers = {
                11: {"flatrate": [{"provider_id": 8, "provider_name": "Netflix"}],
                     "rent": [{"provider_id": 337, "provider_name": "Disney+"}]},
                12: {"flatrate": [{"provider_id": 337, "provider_name": "Disney+"}]},
            }
            if path == "/movie/11" and append == "watch/providers,credits,release_dates":
                data = {"id": 11, "title": "Eleven", "watch/providers": {"results": {"US": providers[11]}}}
            elif path == "/movie/1" and append == "recommendations,release_dates":
                data = {"recommendations": discover_result([11, 12], "movie"), "release_dates": {"results": []}}
            elif path == "/person/1/combined_credits":
                data = {"cast": discover_result([11, 12], "movie")["results"]}
            elif path == "/movie/12" and append == "watch/providers,release_dates":
                data = {"watch/providers": {"results": {"US": providers[12]}}, "release_dates": {"results": []}}
            elif path == "/movie/11/release_dates" or path.startswith("/discover/"):
                data = {"results": []}
            else:
                raise AssertionError(f"Unexpected TMDB lookup: {path} {append}")
            return httpx.Response(200, json=data)

        clear_tmdb_cache()
        self.addCleanup(clear_tmdb_cache)
        route = "/api/me/recommendations?streaming_only=true&limit=1"
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(upstream)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client),
              patch("app.recommendations.favorite_signals", return_value=([seed], people)) as favorites):
            details = self.client.get("/api/catalog/movie/11")
            first = self.client.get(route, headers=self.headers())
            previous_requests = len(requests)
            app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Disney+"])
            favorites.return_value = ([], people)
            second = self.client.get(route, headers=self.headers(str(uuid4())))

        self.assertEqual(details.status_code, 200)
        self.assertEqual(details.json()["availability"]["flatrate"], ["Netflix"])
        self.assertEqual(first.status_code, 200)
        self.assertEqual([item["id"] for item in first.json()["items"]], [11])
        self.assertEqual(second.status_code, 200)
        self.assertEqual([item["id"] for item in second.json()["items"]], [12])
        self.assertIn(("/movie/12", "watch/providers,release_dates"), requests[:previous_requests])
        self.assertIn(("/movie/11/release_dates", None), requests[:previous_requests])
        self.assertCountEqual(requests[previous_requests:], [("/discover/movie", None), ("/discover/tv", None)])

    def test_unfiltered_discover_reuses_related_titles_and_audience_ratings_from_streaming(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite show", "genre_ids": []}
        related = discover_result([2, 3], "tv")
        requests = []

        def audience_data(title_id):
            return {"results": [{"iso_3166_1": "US", "rating": "TV-Y" if title_id == 2 else "TV-MA"}]}

        def upstream(request):
            path = request.url.path.removeprefix("/3")
            requests.append(path)
            append = request.url.params.get("append_to_response")
            if append == "recommendations,content_ratings":
                data = {"recommendations": related, "content_ratings": audience_data(1)}
            elif append == "watch/providers,content_ratings":
                title_id = int(path.split("/")[2])
                data = {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                        "content_ratings": audience_data(title_id)}
            elif path == "/tv/1/recommendations":
                data = related
            elif path.endswith("/content_ratings"):
                data = audience_data(int(path.split("/")[2]))
            else:
                data = {"results": []}
            return httpx.Response(200, json=data)

        clear_tmdb_cache()
        self.addCleanup(clear_tmdb_cache)
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(upstream)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client),
              patch("app.recommendations.favorite_signals", return_value=([seed], []))):
            streaming = self.client.get("/api/me/recommendations?streaming_only=true&limit=1", headers=self.headers())
            first_count = len(requests)
            unfiltered = self.client.get("/api/me/recommendations?limit=1", headers=self.headers())

        self.assertEqual((streaming.status_code, unfiltered.status_code), (200, 200))
        self.assertEqual([item["id"] for item in streaming.json()["items"]], [3])
        self.assertEqual(unfiltered.json(), streaming.json())
        self.assertEqual(requests[first_count:], [])

    def test_streaming_reuses_seed_sections_when_stored_genres_and_ratings_are_available(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        related = discover_result([2, 3], "tv")
        self.addCleanup(clear_tmdb_cache)

        for genres, valid_rating, expected_seed_calls in (([18], True, 0), ([], True, 1), ([18], False, 1)):
            with self.subTest(genres=genres, valid_rating=valid_rating):
                clear_tmdb_cache()
                seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite show", "genre_ids": genres}
                requests = []

                def audience_data(title_id):
                    rating = "TV-Y" if title_id == 2 else "TV-MA"
                    return {"results": [{"iso_3166_1": "US", "rating": rating}]}

                def upstream(request):
                    path = request.url.path.removeprefix("/3")
                    requests.append(path)
                    append = request.url.params.get("append_to_response")
                    if append == "recommendations,content_ratings":
                        data = {"genres": [{"id": 18}], "recommendations": related, "content_ratings": audience_data(1)}
                    elif append == "watch/providers,content_ratings":
                        title_id = int(path.split("/")[2])
                        data = {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                                "content_ratings": audience_data(title_id)}
                    elif path == "/tv/1/recommendations":
                        data = related
                    elif path == "/tv/1/content_ratings" and not valid_rating:
                        data = {"results": {}}
                    elif path.endswith("/content_ratings"):
                        data = audience_data(int(path.split("/")[2]))
                    else:
                        data = {"results": []}
                    return httpx.Response(200, json=data)

                with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(upstream)) as client,
                      patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
                      patch("app.catalog._get_client", return_value=client),
                      patch("app.recommendations.favorite_signals", return_value=([seed], []))):
                    unfiltered = self.client.get("/api/me/recommendations?limit=1", headers=self.headers())
                    first_count = len(requests)
                    streaming = self.client.get("/api/me/recommendations?streaming_only=true&limit=1", headers=self.headers())

                self.assertEqual((unfiltered.status_code, streaming.status_code), (200, 200))
                self.assertEqual([item["id"] for item in streaming.json()["items"]], [3])
                self.assertEqual(requests[first_count:].count("/tv/1"), expected_seed_calls)
                self.assertIn("/tv/3", requests[first_count:])
                if expected_seed_calls == 0:
                    self.assertCountEqual(requests[first_count:], ["/discover/tv", "/tv/2", "/tv/3"])

    def test_streaming_uses_one_refill_call_for_related_titles_only_after_successful_checks(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite", "genre_ids": []}

        for fourth_check, catalog_unavailable, expected in (
            ("flatrate", False, [10, 11, 12, 13, 14, 70]),
            ("rent", False, [10, 11, 12, 70, 71]),
            ("unavailable", False, [10, 11, 12, 70, 71]),
            ("flatrate", True, [10, 11, 12, 13, 70, 71]),
        ):
            with self.subTest(fourth_check=fourth_check, catalog_unavailable=catalog_unavailable):
                def results(path, params, **_):
                    if path == "/movie/1":
                        return {"recommendations": discover_result(range(10, 18), "movie"),
                                "release_dates": {"results": []}}
                    if path.startswith("/movie/"):
                        offer = fourth_check if path == "/movie/13" else "flatrate"
                        if offer == "unavailable":
                            raise APIError(503, "catalog_unavailable", "Provider data unavailable")
                        return {"watch/providers": {"results": {"US": {offer: [{"provider_id": 8}]}}},
                                "release_dates": {"results": []}}
                    if "with_genres" in params:
                        if catalog_unavailable and path == "/discover/tv":
                            raise APIError(503, "catalog_unavailable", "Genre page unavailable")
                        return {"results": []}
                    if path == "/discover/movie":
                        return discover_result([70], "movie")
                    return discover_result([71], "tv")

                with (patch("app.recommendations.MAX_TMDB_CALLS", 9),
                      patch("app.recommendations.favorite_signals", return_value=([seed], [])),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations?streaming_only=true&limit=6",
                                               headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], expected)
                self.assertEqual(tmdb.call_count, 9)

    def test_streaming_refill_can_verify_low_vote_related_titles_in_one_search(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([], history_exclusions={("movie", 17)})
        seed = {"media_type": "movie", "tmdb_id": 1, "name": "Favorite", "genre_ids": []}
        related = discover_result(range(10, 18), "movie")
        for item in related["results"]:
            item["vote_count"] = 2

        for rental, expected in (
            (False, [10, 11, 12, 13, 14, 15, 30]),
            (True, [11, 12, 13, 14, 15, 30]),
        ):
            with self.subTest(rental=rental):
                def results(path, params, **_):
                    if path == "/movie/1":
                        return {"recommendations": related, "release_dates": {"results": []}}
                    if path.startswith("/movie/"):
                        offer = "rent" if rental and path == "/movie/10" else "flatrate"
                        return {"watch/providers": {"results": {"US": {offer: [{"provider_id": 8}]}}},
                                "release_dates": {"results": []}}
                    if path != "/discover/movie" or "with_genres" in params:
                        return {"results": []}
                    self.assertEqual((params["watch_region"], params["with_watch_providers"],
                                      params["with_watch_monetization_types"]), ("US", "8", "flatrate"))
                    page = discover_result([10, 14, 15, 17, 99, 30], "movie")
                    for item in page["results"]:
                        item["vote_count"] = 10 if item["id"] == 30 else 2
                        item["popularity"] = 110 - item["id"]
                    return {"results": [item for item in page["results"] if item["vote_count"] >= params["vote_count.gte"]]}

                with (patch("app.recommendations.MAX_TMDB_CALLS", 9),
                      patch("app.recommendations.favorite_signals", return_value=([seed], [])),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations?streaming_only=true&limit=7",
                                               headers=self.headers())

                self.assertEqual(response.status_code, 200)
                self.assertEqual([item["id"] for item in response.json()["items"]], expected)
                self.assertEqual(tmdb.call_count, 9)
                self.assertIn(2, [params["vote_count.gte"] for path, params in (call.args for call in tmdb.call_args_list)
                                  if path == "/discover/movie"])

    def test_streaming_prioritizes_tv_refill_when_the_remaining_budget_allows_one_search(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Drama"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seed = {"media_type": "tv", "tmdb_id": 1, "name": "Favorite show", "genre_ids": []}

        def results(path, params, **_):
            if path == "/tv/1":
                return {"recommendations": discover_result(range(10, 18), "tv"), "content_ratings": {"results": []}}
            if path.startswith("/tv/"):
                return {"watch/providers": {"results": {"US": {"flatrate": [{"provider_id": 8}]}}},
                        "content_ratings": {"results": []}}
            if path == "/discover/tv" and "with_genres" not in params:
                self.assertEqual((params["watch_region"], params["with_watch_providers"],
                                  params["with_watch_monetization_types"]), ("US", "8", "flatrate"))
                return discover_result([70], "tv")
            return {"results": []}

        with (patch("app.recommendations.MAX_TMDB_CALLS", 9),
              patch("app.recommendations.favorite_signals", return_value=([seed], [])),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=6", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["media_type"], item["id"]) for item in response.json()["items"]],
                         [("tv", title_id) for title_id in (10, 11, 12, 13, 14, 70)])
        self.assertEqual(tmdb.call_count, 9)
        general_paths = [path for path, params in (call.args for call in tmdb.call_args_list)
                         if path.startswith("/discover/") and "with_genres" not in params]
        self.assertEqual(general_paths, ["/discover/tv"])

    def test_streaming_reuses_calls_reserved_for_cached_general_searches(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences(["Comedy", "Mystery", "Western"], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        seeds = [{"media_type": "movie", "tmdb_id": title_id, "name": f"Seed {title_id}", "genre_ids": [18]}
                 for title_id in range(1, 4)]
        people = [{"id": person_id, "name": f"Person {person_id}"} for person_id in range(1, 4)]

        def cached_response(path, params):
            if path in ("/discover/movie", "/discover/tv") and params["vote_count.gte"] == 10:
                return {"results": [], "total_pages": 0}
            return None

        for extra_rental in (False, True):
            with self.subTest(extra_rental=extra_rental):
                def results(path, params, **_):
                    append = (params or {}).get("append_to_response")
                    if append == "recommendations,release_dates":
                        first = int(path.split("/")[-1]) * 10
                        return {"recommendations": discover_result(range(first, first + 8), "movie"),
                                "release_dates": {"results": []}}
                    if append == "watch/providers,release_dates":
                        category = "rent" if extra_rental and path == "/movie/13" else "flatrate"
                        return {"watch/providers": {"results": {"US": {category: [{"provider_id": 8}]}}},
                                "release_dates": {"results": []}}
                    if path.startswith("/discover/"):
                        self.assertEqual(params["vote_count.gte"], 50)
                    return {"results": []}

                with (patch("app.recommendations.favorite_signals", return_value=(seeds, people)),
                      patch("app.recommendations.cached_tmdb_response", side_effect=cached_response),
                      patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
                    response = self.client.get("/api/me/recommendations?streaming_only=true", headers=self.headers())

                self.assertEqual(response.status_code, 200)
                verified = [10, 20, 30, 11, 21, 31, 12, 22, 32]
                if not extra_rental:
                    verified.append(13)
                self.assertEqual([item["id"] for item in response.json()["items"]], verified)
                self.assertEqual(tmdb.call_count, MAX_TMDB_CALLS)

    def test_streaming_checks_more_candidates_when_early_titles_are_rent_only(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([], ["Netflix"])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])
        people = [{"id": 1, "name": "Favorite person"}]

        def results(path, params, **_):
            if path == "/person/1/combined_credits":
                return {"cast": discover_result(range(100, 117), "movie")["results"]}
            if path.endswith("/watch/providers"):
                title_id = int(path.split("/")[2])
                category = "rent" if title_id < 106 else "flatrate"
                return {"results": {"US": {category: [{"provider_id": 8}]}}}
            return {"results": []}

        with (patch("app.recommendations.favorite_signals", return_value=([], people)),
              patch("app.recommendations.tmdb_get", side_effect=results) as tmdb):
            response = self.client.get("/api/me/recommendations?streaming_only=true&limit=3", headers=self.headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], [106, 107, 108])
        self.assertLessEqual(tmdb.call_count, MAX_TMDB_CALLS)

    def test_upstream_timeout_summary_is_logged_for_an_error_response(self):
        app.dependency_overrides[preference_store] = lambda: FakePreferences([])
        app.dependency_overrides[library_store] = lambda: FakeLibrary([])

        def timeout(request):
            raise httpx.ReadTimeout("fixture timed out", request=request)

        clear_tmdb_cache()
        self.addCleanup(clear_tmdb_cache)
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(timeout)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client),
              self.assertLogs("uvicorn.error.odinstream.recommendations", level="INFO") as logs):
            response = self.client.get("/api/me/recommendations", headers=self.headers())
        self.assertEqual(response.status_code, 503)
        self.assertIn("status=503", logs.output[0])
        self.assertIn("upstream_requests=3 cache_hits=0 upstream_timeouts=3", logs.output[0])

    def test_deadline_returns_completed_results_without_waiting_for_a_slow_lookup(self):
        finish = Event()
        started = Event()

        def results(path):
            if path == "/discover/tv":
                started.set()
                finish.wait(timeout=5)
                return discover_result([2], "tv")
            return discover_result([1], "movie")

        try:
            with patch("app.recommendations.TMDB_DEADLINE_SECONDS", 0.5):
                response = self.run_with(["Drama"], [], results)
            self.assertTrue(started.is_set())
            self.assertFalse(finish.is_set())
            self.assertEqual(response.status_code, 200)
            self.assertEqual([item["id"] for item in response.json()["items"]], [1])
        finally:
            finish.set()

    def test_primary_timeout_leaves_time_for_trending_fallback(self):
        finish = Event()

        def results(path):
            if path == "/trending/all/week":
                return discover_result([4], "movie")
            finish.wait(timeout=5)
            return {"results": []}

        try:
            with patch("app.recommendations.TMDB_DEADLINE_SECONDS", 0.5):
                response = self.run_with(["Drama"], [], results)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["basis"], "popular")
            self.assertEqual([item["id"] for item in response.json()["items"]], [4])
        finally:
            finish.set()



if __name__ == "__main__":
    unittest.main()
