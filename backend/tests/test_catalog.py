import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from threading import Event
from unittest.mock import MagicMock, patch
from uuid import uuid4

import httpx
import jwt
from fastapi.testclient import TestClient

from app.accounts import preference_store
from app.catalog import cached_tmdb_response, clear_tmdb_cache, streaming_provider_ids, tmdb_get
from app.errors import APIError
from app.main import app
from app.settings import Settings, get_settings


class CatalogTest(unittest.TestCase):
    def setUp(self):
        clear_tmdb_cache()
        self.client = TestClient(app, client=(self.id(), 50000))

    def tearDown(self):
        clear_tmdb_cache()

    def test_search_filters_people_and_maps_titles(self):
        results = {"results": [
            {"id": 1, "media_type": "movie", "title": "A", "release_date": "2024-01-01"},
            {"id": 2, "media_type": "tv", "name": "B"},
            {"id": 3, "media_type": "person", "name": "C"},
        ], "page": 1, "total_pages": 1}
        with patch("app.catalog.tmdb_get", return_value=results):
            response = self.client.get("/api/catalog/search", params={"query": "A"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(x["media_type"], x["name"]) for x in response.json()["items"]], [("movie", "A"), ("tv", "B")])

    def test_streaming_services_merge_movie_and_tv_using_us_priority(self):
        movie = {"results": [
            {"provider_id": 8, "provider_name": "Netflix", "display_priority": 20,
             "display_priorities": {"US": 1}},
            {"provider_id": 1899, "provider_name": "HBO Max", "display_priority": 8},
            {"provider_id": 385, "provider_name": "Peacock Premium", "display_priority": 6},
        ]}
        tv = {"results": [
            {"provider_id": 384, "provider_name": "HBO Max", "display_priority": 3},
            {"provider_id": 386, "provider_name": "PEACOCK  PREMIUM", "display_priority": 2,
             "display_priorities": "invalid"},
        ]}
        with patch("app.catalog.tmdb_get", side_effect=[movie, tv]) as fetch:
            response = self.client.get("/api/catalog/streaming-services")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"items": ["Netflix", "Peacock Premium", "Max"]})
        self.assertEqual([call.args for call in fetch.call_args_list], [
            ("/watch/providers/movie", {"watch_region": "US"}),
            ("/watch/providers/tv", {"watch_region": "US"}),
        ])

    def test_popular_services_do_not_load_the_directory(self):
        with patch("app.catalog.tmdb_get") as fetch:
            response = self.client.get("/api/catalog/streaming-services/popular")
        self.assertEqual(response.status_code, 200)
        names = response.json()["items"]
        self.assertEqual(len(set(names)), 15)
        self.assertIn("Starz", names)
        self.assertNotIn("Amazon Video", names)
        fetch.assert_not_called()

    def test_service_directory_search_is_bounded_and_preserves_distinct_plans(self):
        names = ["Amazon Prime Video", "Amazon Prime Video with Ads", "Amazon Prime Video Free with Ads",
                 "Amazon Video", "Peacock Premium", "Peacock Premium Plus", "Paramount Plus Premium",
                 *(f"Specialty {i:02d}" for i in range(20))]
        providers = {"results": [{"provider_id": 1000 + i, "provider_name": name} for i, name in enumerate(names)]}
        with patch("app.catalog.tmdb_get", return_value=providers):
            base = "/api/catalog/streaming-services"
            self.assertEqual(self.client.get(f"{base}/search", params={"q": "hbo max"}).json()["items"], ["Max"])
            self.assertEqual(len(self.client.get(f"{base}/search", params={"q": "specialty"}).json()["items"]), 12)
            catalog = self.client.get(base, params={"view": "directory"}).json()["items"]
            self.assertEqual(streaming_provider_ids(["Amazon Prime Video with Ads"]), {1000, 1001})

        self.assertEqual(catalog, sorted(catalog, key=str.casefold))
        self.assertIn("Paramount Plus Premium", catalog)
        self.assertIn("Specialty 19", catalog)
        for name in names[1:4] + ["Peacock Premium Plus"]:
            self.assertNotIn(name, catalog)

    def test_trending_excludes_people_and_adult_titles(self):
        movies = [
            {"id": index, "media_type": "movie", "title": f"Movie {index}", "backdrop_path": "/wide.jpg"}
            for index in range(10, 17)
        ]
        results = {"results": [
            {"id": 1, "media_type": "person", "name": "Actor"},
            {"id": 2, "media_type": "movie", "title": "Adult", "adult": True},
            *movies,
        ]}
        with patch("app.catalog.tmdb_get", return_value=results) as fetch:
            response = self.client.get("/api/catalog/trending")
        fetch.assert_called_once_with("/trending/all/week")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()["items"]], list(range(10, 16)))
        self.assertEqual(response.json()["items"][0]["backdrop_path"], "/wide.jpg")

    def test_trending_recovers_after_tmdb_returns_an_invalid_results_shape(self):
        self.assert_trending_recovers(200, {"results": None}, 502, "catalog_upstream_error")

    def test_trending_recovers_after_tmdb_rate_limits_the_request(self):
        self.assert_trending_recovers(429, {"status_message": "Rate limited"}, 503, "catalog_rate_limited")

    def assert_trending_recovers(self, upstream_status, error_body, api_status, error_code):
        replies = iter([
            (upstream_status, error_body),
            (200, {"results": [{"id": 42, "media_type": "movie", "title": "Recovered"}]}),
        ])
        requests = []

        def respond(request):
            requests.append(request.url.path)
            status, body = next(replies)
            return httpx.Response(status, json=body)

        with (
            httpx.Client(base_url="https://tmdb.example.test", transport=httpx.MockTransport(respond)) as upstream,
            patch("app.catalog._get_client", return_value=upstream),
            patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "test-token"}),
        ):
            failed = self.client.get("/api/catalog/trending")
            recovered = self.client.get("/api/catalog/trending")
            cached = self.client.get("/api/catalog/trending")

        self.assertEqual(failed.status_code, api_status)
        self.assertEqual(failed.json()["error"], error_code)
        self.assertEqual(recovered.status_code, 200)
        self.assertEqual([item["id"] for item in recovered.json()["items"]], [42])
        self.assertEqual(cached.status_code, 200)
        self.assertEqual(cached.json(), recovered.json())
        self.assertEqual(requests, ["/trending/all/week", "/trending/all/week"])

    def test_card_subscriptions_return_only_unique_us_subscription_names(self):
        providers = {"results": {
            "US": {"flatrate": [{"provider_name": "Netflix"}, {"provider_name": "netflix"}, None],
                   "rent": [{"provider_name": "Rental store"}]},
            "GB": {"flatrate": [{"provider_name": "UK service"}]},
        }}
        with patch("app.catalog.tmdb_get", return_value=providers) as fetch:
            response = self.client.get("/api/catalog/tv/42/subscriptions")
        fetch.assert_called_once_with("/tv/42/watch/providers")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"items": ["Netflix"]})

    def test_people_search_includes_credits_to_distinguish_names(self):
        results = {"page": 2, "total_pages": 3, "results": [
            {"id": 11, "name": "Alex", "known_for_department": "Directing",
             "known_for": [{"title": "Film"}, {"name": "Series"}, {"title": "Adult", "adult": True}]},
            {"id": 12, "name": "Adult person", "adult": True},
        ]}
        with patch("app.catalog.tmdb_get", return_value=results) as fetch:
            response = self.client.get("/api/catalog/people/search", params={"query": " Alex ", "page": 2})
        fetch.assert_called_once_with("/search/person", {"query": "Alex", "page": 2, "include_adult": "false"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"page": 2, "total_pages": 3, "items": [
            {"id": 11, "name": "Alex", "profile_path": None, "known_for_department": "Directing",
             "known_for": ["Film", "Series"]},
        ]})

    def test_search_type_uses_the_matching_tmdb_endpoint(self):
        results = {"results": [{"id": 1, "name": "A show"}], "page": 2, "total_pages": 3}
        with patch("app.catalog.tmdb_get", return_value=results) as fetch:
            response = self.client.get("/api/catalog/search?query=show&media_type=tv&page=2")
        fetch.assert_called_once_with("/search/tv", {"query": "show", "page": 2, "include_adult": "false"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["items"][0]["media_type"], "tv")
        self.assertEqual(response.json()["total_pages"], 3)

    def test_service_filter_uses_saved_subscriptions_and_pagination(self):
        secret = "test-secret-that-is-longer-than-32-characters"
        settings = Settings("https://example.supabase.co", secret, "", ())
        user = str(uuid4())
        token = jwt.encode({"sub": user, "aud": "authenticated", "iss": settings.issuer,
                            "exp": int(time.time()) + 600, "role": "authenticated"}, secret, algorithm="HS256")
        app.dependency_overrides[get_settings] = lambda: settings
        app.dependency_overrides[preference_store] = lambda: type("Store", (), {"get": lambda _, uid: {"streaming_services": ["Netflix"]}})()
        results = {"results": [{"id": 1, "media_type": "movie", "title": "A"},
                               {"id": 2, "media_type": "tv", "name": "B"}], "page": 2, "total_pages": 3}

        def upstream(path, params=None):
            if path == "/search/multi":
                return results
            if path == "/movie/1/watch/providers":
                return {"results": {"US": {"flatrate": [{"provider_id": 8, "provider_name": "Netflix"}]}}}
            return {"results": {"US": {"rent": [{"provider_id": 8}]}}}

        try:
            with patch("app.catalog.tmdb_get", side_effect=upstream):
                response = self.client.get("/api/me/catalog/search?query=A&page=2", headers={"Authorization": "Bearer " + token})
            self.assertEqual(response.status_code, 200)
            self.assertEqual([item["id"] for item in response.json()["items"]], [1])
            self.assertEqual(response.json()["items"][0]["subscription_providers"], ["Netflix"])
            self.assertEqual((response.json()["page"], response.json()["total_pages"]), (2, 3))
            self.assertEqual(self.client.get("/api/me/catalog/search?query=A").status_code, 401)
            app.dependency_overrides[preference_store] = lambda: type("Store", (), {"get": lambda _, uid: {"streaming_services": []}})()
            self.assertEqual(self.client.get("/api/me/catalog/search?query=A", headers={"Authorization": "Bearer " + token}).json()["error"], "no_streaming_services")
            app.dependency_overrides[preference_store] = lambda: type("Store", (), {"get": lambda _, uid: {"streaming_services": ["Netflix"]}})()
            with patch("app.catalog.tmdb_get", side_effect=APIError(503, "catalog_unavailable", "offline")):
                self.assertEqual(self.client.get("/api/me/catalog/search?query=A", headers={"Authorization": "Bearer " + token}).status_code, 503)
        finally:
            app.dependency_overrides.clear()

    def test_validation_errors_share_error_shape(self):
        response = self.client.get("/api/catalog/search", params={"query": "x", "page": 0})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["error"], "validation_error")
        self.assertIn("message", response.json())
        self.assertEqual(response.json()["details"][0]["field"], "query.page")

    def test_details_and_missing_us_availability(self):
        with patch("app.catalog.tmdb_get", return_value={"id": 1, "title": "A", "watch/providers": {"results": {}}}):
            response = self.client.get("/api/catalog/movie/1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["availability"], {"region": "US", "link": None, "flatrate": [], "rent": [],
                                                           "buy": [], "available_regions": []})

    def test_title_details_include_a_tmdb_average_only_for_rated_titles(self):
        for vote_average, vote_count, expected in ((8.31, 12, 8.31), (0, 0, None), ("8.31", 12, None)):
            with self.subTest(vote_average=vote_average, vote_count=vote_count):
                data = {"id": 1, "title": "A", "watch/providers": {"results": {}},
                        "vote_average": vote_average, "vote_count": vote_count, "backdrop_path": "/scene.jpg"}
                with patch("app.catalog.tmdb_get", return_value=data):
                    response = self.client.get("/api/catalog/movie/1")
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["tmdb_vote_average"], expected)
                self.assertEqual(response.json()["backdrop_path"], "/scene.jpg")

    def test_movie_theatrical_status_follows_the_selected_country(self):
        today = date.today()
        opening = (today + timedelta(days=7)).isoformat()
        data = {"id": 1, "title": "A", "watch/providers": {"results": {}}, "release_dates": {"results": [
            {"iso_3166_1": "US", "release_dates": [
                {"type": 1, "release_date": today.isoformat()},
                {"type": 3, "release_date": opening + "T00:00:00.000Z"},
                {"type": 2, "release_date": "unknown"},
            ]},
            {"iso_3166_1": "GB", "release_dates": [{"type": 2, "release_date": today.isoformat()}]},
        ]}}

        def upstream(path, params=None, **_kwargs):
            if path == "/movie/1":
                return data
            self.assertEqual(path, "/movie/now_playing")
            self.assertEqual(params["region"], "GB")
            return {"results": [{"id": 1}] if params["page"] == 2 else [], "total_pages": 2}

        with patch("app.catalog.tmdb_get", side_effect=upstream):
            us = self.client.get("/api/catalog/movie/1").json()["availability"]
            gb = self.client.get("/api/catalog/movie/1/availability?region=GB").json()
            fr = self.client.get("/api/catalog/movie/1/availability?region=FR").json()
        self.assertEqual(us["available_regions"], ["GB", "US"])
        self.assertEqual(us["theatrical"], {"status": "upcoming", "release_date": opening})
        self.assertEqual(gb["theatrical"], {"status": "in_theaters"})
        self.assertNotIn("theatrical", fr)

    def test_movie_release_date_alone_does_not_imply_it_is_still_in_theaters(self):
        data = {"id": 1, "title": "A", "watch/providers": {"results": {
            "US": {"flatrate": [{"provider_name": "Netflix"}]},
        }}, "release_dates": {"results": [
            {"iso_3166_1": "US", "release_dates": [{"type": 3, "release_date": "2005-01-01"}]},
        ]}}
        for list_result in ({"results": [], "total_pages": 1}, APIError(503, "catalog_unavailable", "Unavailable.")):
            with self.subTest(list_result=list_result):
                with patch("app.catalog.tmdb_get", side_effect=[data, list_result]):
                    response = self.client.get("/api/catalog/movie/1")
                self.assertEqual(response.status_code, 200)
                self.assertNotIn("theatrical", response.json()["availability"])
                self.assertEqual(response.json()["availability"]["flatrate"], ["Netflix"])

    def test_availability_by_country_defaults_to_us(self):
        providers = {"results": {
            "US": {"link": "https://www.themoviedb.org/movie/1/watch?locale=US",
                   "flatrate": [{"provider_id": 8, "provider_name": "Netflix"}]},
            "GB": {"link": "https://www.themoviedb.org/movie/1/watch?locale=GB",
                   "rent": [{"provider_id": 2, "provider_name": "Apple TV"}], "buy": ["bad row"]},
            "CA": {"flatrate": [{"provider_id": 337, "provider_name": "Disney Plus"}]},
            "bad": {"flatrate": []}, "DE": "not an object",
        }}
        with patch("app.catalog.tmdb_get", return_value={"id": 1, "title": "A", "watch/providers": providers}):
            default = self.client.get("/api/catalog/movie/1").json()["availability"]
            british = self.client.get("/api/catalog/movie/1?region=gb").json()["availability"]
            switched = self.client.get("/api/catalog/movie/1/availability", params={"region": "CA"})
            missing = self.client.get("/api/catalog/movie/1/availability", params={"region": "FR"}).json()
            invalid = self.client.get("/api/catalog/movie/1/availability", params={"region": "USA"})
        self.assertEqual((default["region"], default["flatrate"]), ("US", ["Netflix"]))
        self.assertEqual(default["available_regions"], ["CA", "GB", "US"])
        self.assertEqual((british["region"], british["rent"], british["buy"], british["flatrate"]),
                         ("GB", ["Apple TV"], [], []))
        self.assertTrue(british["link"].endswith("locale=GB"))
        self.assertEqual(switched.status_code, 200)
        self.assertEqual((switched.json()["flatrate"], switched.json()["link"]), (["Disney Plus"], None))
        self.assertEqual((missing["region"], missing["flatrate"], missing["rent"], missing["buy"]), ("FR", [], [], []))
        self.assertEqual(invalid.status_code, 422)

    def test_details_survive_a_watch_provider_outage_and_missing_optional_metadata(self):
        data = {"id": 1, "title": "A", "genres": None, "credits": {"cast": [None], "crew": [None]}}
        with patch("app.catalog.tmdb_get", side_effect=[
            data, APIError(503, "catalog_unavailable", "Movie and TV data is unavailable."),
        ]):
            response = self.client.get("/api/catalog/movie/1")
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["name"], "A")
        self.assertEqual(result["genres"], [])
        self.assertEqual(result["cast"], [])
        self.assertEqual(result["directors"], [])
        self.assertEqual(result["availability"], {"region": "US", "link": None, "flatrate": [], "rent": [], "buy": [], "available_regions": []})

    def test_movie_details_include_directors_and_cast(self):
        director = {"id": 2, "name": "Director One", "profile_path": "/director.jpg"}
        data = {"id": 1, "title": "A", "watch/providers": {}, "credits": {
            "crew": [{**director, "job": "Director"}, {**director, "job": "Director"},
                     {"id": 3, "name": "Producer", "job": "Producer"}],
            "cast": [{"id": 4, "name": "Actor", "character": "Lead"}],
        }}
        with patch("app.catalog.tmdb_get", return_value=data) as fetch:
            response = self.client.get("/api/catalog/movie/1")
        fetch.assert_called_once_with("/movie/1", {"append_to_response": "watch/providers,credits,release_dates"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["directors"], [director])
        self.assertEqual(response.json()["cast"][0]["characters"], ["Lead"])

    def test_invalid_inputs(self):
        self.assertEqual(self.client.get("/api/catalog/search", params={"query": "  "}).status_code, 422)
        self.assertEqual(self.client.get("/api/catalog/movie/0").status_code, 422)
        self.assertEqual(self.client.get("/api/catalog/person/1").status_code, 422)

    def test_tv_details_include_cast_from_across_the_series(self):
        data = {
            "id": 1,
            "name": "A show",
            "created_by": [{"id": 5, "name": "Creator", "profile_path": "/creator.jpg"}],
            "watch/providers": {"results": {}},
            "aggregate_credits": {
                "cast": [
                    {"id": 2, "name": "Actor One", "profile_path": "/portrait.jpg",
                     "roles": [{"character": "Lead"}, {"character": "Double"}, {"character": "Lead"}]},
                    {"id": 3, "name": "Actor Two", "roles": []},
                ],
                "crew": [{"id": 4, "name": "Director"}],
            },
        }
        with patch("app.catalog.tmdb_get", return_value=data) as fetch:
            response = self.client.get("/api/catalog/tv/1")
        fetch.assert_called_once_with("/tv/1", {"append_to_response": "watch/providers,aggregate_credits"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["creators"], data["created_by"])
        self.assertEqual(response.json()["directors"], [])
        self.assertEqual(response.json()["cast"], [
            {"id": 2, "name": "Actor One", "profile_path": "/portrait.jpg", "characters": ["Lead", "Double"]},
            {"id": 3, "name": "Actor Two", "profile_path": None, "characters": []},
        ])

    def test_upstream_errors(self):
        request = httpx.Request("GET", "https://api.themoviedb.org/3/movie/1")
        errors = [
            (httpx.HTTPStatusError("404", request=request, response=httpx.Response(404, request=request)), 404),
            (httpx.HTTPStatusError("429", request=request, response=httpx.Response(429, request=request)), 503),
            (httpx.ConnectError("offline", request=request), 503),
        ]
        with patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "test"}):
            for error, status in errors:
                mock_client = MagicMock()
                mock_client.get.side_effect = error
                with self.subTest(status=status), patch("app.catalog._get_client", return_value=mock_client):
                    with self.assertRaises(APIError) as raised:
                        tmdb_get("/movie/1")
                    self.assertEqual(raised.exception.status_code, status)

    def test_only_valid_unscoped_appended_provider_results_are_reused_with_original_expiry(self):
        valid = {"results": {"US": {"flatrate": [{"provider_id": 8}]}}}
        invalid = {"results": {"US": {"flatrate": [{"provider_name": "Netflix"}]}}}
        appended = {"append_to_response": "watch/providers,aggregate_credits"}
        standalone_requests = []

        def upstream(request):
            if request.url.path.endswith("/watch/providers"):
                standalone_requests.append(request.url.path)
                return httpx.Response(200, json=valid)
            data = invalid if request.url.path.endswith("/2") else valid
            return httpx.Response(200, json={"watch/providers": data})

        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(upstream)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client),
              patch("app.catalog.time.monotonic", return_value=1.0) as now,
              patch("app.catalog._TMDB_CACHE_TTL_SECONDS", 10)):
            tmdb_get("/tv/1", appended)
            tmdb_get("/tv/2", appended)
            tmdb_get("/tv/3", {**appended, "language": "en-US"})
            self.assertEqual(cached_tmdb_response("/tv/1/watch/providers"), valid)
            self.assertIsNone(cached_tmdb_response("/tv/2/watch/providers"))
            self.assertIsNone(cached_tmdb_response("/tv/3/watch/providers"))
            self.assertIsNone(cached_tmdb_response("/movie/1/watch/providers"))
            self.assertEqual(tmdb_get("/tv/2/watch/providers"), valid)
            self.assertEqual(tmdb_get("/tv/2/watch/providers"), valid)
            self.assertEqual(standalone_requests, ["/3/tv/2/watch/providers"])
            now.return_value = 9.0
            tmdb_get("/tv/1", appended)
            now.return_value = 11.0
            self.assertIsNone(cached_tmdb_response("/tv/1/watch/providers"))
            self.assertIsNone(cached_tmdb_response("/tv/1", appended))

    def test_only_valid_unscoped_appended_audience_ratings_are_reused(self):
        movie = {"results": [{"iso_3166_1": "US", "release_dates": [{"certification": "PG-13"}]}]}
        tv = {"results": [{"iso_3166_1": "US", "rating": "TV-MA"}]}
        malformed_movie = {"results": [{"iso_3166_1": "US", "release_dates": [None]}]}
        malformed_tv = {"results": [{"iso_3166_1": "US", "rating": ["TV-Y"]}]}
        requests = []

        def upstream(request):
            path = request.url.path.removeprefix("/3")
            requests.append(path)
            if path.endswith("/release_dates"):
                return httpx.Response(200, json=movie)
            if path.endswith("/content_ratings"):
                return httpx.Response(200, json=tv)
            if path.startswith("/movie/"):
                return httpx.Response(200, json={"release_dates": movie if path == "/movie/1" else malformed_movie})
            return httpx.Response(200, json={"content_ratings": malformed_tv if path == "/tv/2" else tv})

        appended = {"append_to_response": "watch/providers,content_ratings"}
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(upstream)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client),
              patch("app.catalog.time.monotonic", return_value=1.0) as now,
              patch("app.catalog._TMDB_CACHE_TTL_SECONDS", 10)):
            movie_append = {"append_to_response": "recommendations,release_dates"}
            tmdb_get("/movie/1", movie_append)
            tmdb_get("/movie/2", movie_append)
            tmdb_get("/tv/1", appended)
            tmdb_get("/tv/2", appended)
            tmdb_get("/tv/3", {**appended, "language": "en-US"})
            self.assertEqual(tmdb_get("/movie/1/release_dates"), movie)
            self.assertEqual(tmdb_get("/tv/1/content_ratings"), tv)
            self.assertIsNone(cached_tmdb_response("/movie/2/release_dates"))
            self.assertIsNone(cached_tmdb_response("/tv/2/content_ratings"))
            self.assertIsNone(cached_tmdb_response("/tv/3/content_ratings"))
            self.assertIsNone(cached_tmdb_response("/tv/1/release_dates"))
            now.return_value = 9.0
            tmdb_get("/tv/1", appended)
            now.return_value = 11.0
            self.assertIsNone(cached_tmdb_response("/tv/1/content_ratings"))
        self.assertEqual(requests, ["/movie/1", "/movie/2", "/tv/1", "/tv/2", "/tv/3"])

    def test_unscoped_appended_recommendations_share_the_original_cache_expiry(self):
        populated = {"page": 1, "results": [{"id": 42, "title": "Related movie"}]}
        empty = {"results": []}
        pages = {"/movie/1": populated, "/movie/2": empty, "/movie/3": {"results": [None]},
                 "/movie/4": populated, "/movie/5": {"results": {}}, "/movie/6": {**populated, "page": 2}}
        requests = []

        def upstream(request):
            path = request.url.path.removeprefix("/3")
            requests.append(path)
            if path == "/movie/1/recommendations":
                return httpx.Response(200, json=populated)
            return httpx.Response(200, json={"recommendations": pages[path]})

        appended = {"append_to_response": "recommendations,release_dates"}
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(upstream)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client),
              patch("app.catalog.time.monotonic", return_value=1.0) as now,
              patch("app.catalog._TMDB_CACHE_TTL_SECONDS", 10)):
            for title_id in (1, 2, 3, 5, 6):
                tmdb_get(f"/movie/{title_id}", appended)
            tmdb_get("/movie/4", {**appended, "language": "en-US"})
            now.return_value = 8.0
            self.assertEqual(tmdb_get("/movie/1/recommendations"), populated)
            self.assertEqual(cached_tmdb_response("/movie/2/recommendations"), empty)
            for title_id in (3, 4, 5, 6):
                self.assertIsNone(cached_tmdb_response(f"/movie/{title_id}/recommendations"))
            self.assertIsNone(cached_tmdb_response("/tv/1/recommendations"))
            now.return_value = 11.0
            self.assertIsNone(cached_tmdb_response("/movie/1/recommendations"))
            self.assertIsNone(cached_tmdb_response("/movie/1", appended))
        self.assertEqual(requests, ["/movie/1", "/movie/2", "/movie/3", "/movie/5", "/movie/6", "/movie/4"])

    def test_simultaneous_public_lookups_share_one_identical_tmdb_request(self):
        entered, release, shared = Event(), Event(), Event()
        regions = []

        def transport(request):
            region = request.url.params.get("region")
            regions.append(region)
            if region == "US":
                entered.set()
                if not release.wait(5):
                    raise AssertionError("TMDB fixture did not receive its release signal")
            return httpx.Response(200, json={"region": region, "results": []})

        def on_event(event):
            if event == "shared":
                shared.set()

        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(transport)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client), ThreadPoolExecutor(max_workers=2) as workers):
            leader = workers.submit(tmdb_get, "/discover/movie", {"region": "US", "page": 1})
            try:
                self.assertTrue(entered.wait(5))
                follower = workers.submit(tmdb_get, "/discover/movie", {"page": 1, "region": "US"}, on_event=on_event)
                self.assertTrue(shared.wait(5))
                self.assertEqual(tmdb_get("/discover/movie", {"region": "GB", "page": 1}), {"region": "GB", "results": []})
            finally:
                release.set()
            self.assertEqual(leader.result(5), {"region": "US", "results": []})
            self.assertEqual(follower.result(5), {"region": "US", "results": []})
            self.assertEqual(tmdb_get("/discover/movie", {"region": "US", "page": 1}), {"region": "US", "results": []})

        self.assertEqual(regions, ["US", "GB"])

    def test_shared_lookup_respects_a_shorter_waiter_deadline(self):
        entered, release = Event(), Event()
        upstream = []

        def transport(request):
            upstream.append(request.url.path)
            entered.set()
            if not release.wait(5):
                raise AssertionError("TMDB fixture did not receive its release signal")
            return httpx.Response(200, json={"id": 1})

        events = []
        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(transport)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client), ThreadPoolExecutor(max_workers=1) as workers):
            leader = workers.submit(tmdb_get, "/movie/1")
            try:
                self.assertTrue(entered.wait(5))
                with self.assertRaises(APIError) as caught:
                    tmdb_get("/movie/1", timeout=0.05, on_event=events.append)
                self.assertEqual(caught.exception.status_code, 503)
                self.assertFalse(leader.done())
            finally:
                release.set()
            self.assertEqual(leader.result(5), {"id": 1})
            self.assertEqual(tmdb_get("/movie/1"), {"id": 1})

        self.assertEqual(events, ["shared", "shared_timeout"])
        self.assertEqual(upstream, ["/3/movie/1"])

    def test_longer_waiter_can_retry_after_a_short_upstream_timeout(self):
        entered, release, shared = Event(), Event(), Event()
        upstream = []
        events = []

        def transport(request):
            upstream.append(request.url.path)
            if len(upstream) == 1:
                entered.set()
                if not release.wait(5):
                    raise AssertionError("TMDB fixture did not receive its release signal")
                raise httpx.ReadTimeout("short lookup expired", request=request)
            return httpx.Response(200, json={"id": 1})

        def on_event(event):
            events.append(event)
            if event == "shared":
                shared.set()

        with (httpx.Client(base_url="https://api.themoviedb.org/3", transport=httpx.MockTransport(transport)) as client,
              patch.dict("os.environ", {"TMDB_READ_ACCESS_TOKEN": "fixture-token"}),
              patch("app.catalog._get_client", return_value=client), ThreadPoolExecutor(max_workers=2) as workers):
            leader = workers.submit(tmdb_get, "/movie/1", timeout=0.1)
            try:
                self.assertTrue(entered.wait(5))
                follower = workers.submit(tmdb_get, "/movie/1", timeout=5, on_event=on_event)
                self.assertTrue(shared.wait(5))
            finally:
                release.set()
            with self.assertRaises(APIError):
                leader.result(5)
            self.assertEqual(follower.result(5), {"id": 1})

        self.assertEqual(events, ["shared", "upstream"])
        self.assertEqual(upstream, ["/3/movie/1", "/3/movie/1"])

    def test_title_details_keep_valid_watch_options_with_incomplete_provider_data(self):
        data = {"id": 1, "title": "A", "watch/providers": {"results": {"US": {
            "link": {}, "flatrate": [None, {"provider_name": " Example service "}], "rent": None,
        }}}}
        with patch("app.catalog.tmdb_get", return_value=data):
            response = self.client.get("/api/catalog/movie/1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["availability"], {
            "region": "US", "link": None, "flatrate": ["Example service"], "rent": [], "buy": [], "available_regions": ["US"],
        })

    def test_title_details_preserve_valid_seasons_when_optional_metadata_is_missing(self):
        data = {"id": 1, "name": "Show", "watch/providers": {"results": {}}, "seasons": [
            None, {"season_number": False}, {"season_number": 1, "name": None},
            {"season_number": 2, "name": "Season Two", "episode_count": 3},
        ]}
        with patch("app.catalog.tmdb_get", return_value=data):
            response = self.client.get("/api/catalog/tv/1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["seasons"], [
            {"season_number": 1, "name": "Season 1", "episode_count": 0},
            {"season_number": 2, "name": "Season Two", "episode_count": 3},
        ])
        with patch("app.catalog.tmdb_get", return_value={**data, "seasons": None}):
            response = self.client.get("/api/catalog/tv/1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["seasons"], [])

    def test_season_route(self):
        data = {"name": "Season 1", "episodes": [
            {"episode_number": 1, "name": "Pilot", "still_path": "/pilot.jpg",
             "crew": [{"id": 7, "name": "Director", "job": "Director"}]},
            {"episode_number": 2, "name": "Second"},
        ]}
        with patch("app.catalog.tmdb_get", return_value=data):
            response = self.client.get("/api/catalog/tv/1/seasons/1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["episodes"][0]["name"], "Pilot")
        self.assertEqual(response.json()["episodes"][0]["still_path"], "/pilot.jpg")
        self.assertIsNone(response.json()["episodes"][1]["still_path"])
        self.assertEqual(response.json()["episodes"][0]["directors"], [
            {"id": 7, "name": "Director", "profile_path": None},
        ])
        self.assertEqual(response.json()["episodes"][1]["directors"], [])

    def test_season_route_rejects_unverifiable_episodes_but_accepts_an_empty_season(self):
        path = "/api/catalog/tv/1/seasons/1"
        for data in (
            {}, {"episodes": None}, {"episodes": [None]}, {"episodes": [{"episode_number": 0}]},
            {"episodes": [{"episode_number": True}]}, {"season_number": 2, "episodes": []},
        ):
            with self.subTest(data=data), patch("app.catalog.tmdb_get", return_value=data):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 502)
                self.assertEqual(response.json()["error"], "catalog_upstream_error")
        with patch("app.catalog.tmdb_get", return_value={"season_number": 1, "episodes": []}):
            response = self.client.get(path)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["episodes"], [])

    def test_person_credits_include_only_distinct_cast_titles(self):
        movie = {"id": 1, "media_type": "movie", "title": "Movie", "release_date": "2022-01-01"}
        show = {"id": 1, "media_type": "tv", "name": "Show", "first_air_date": "2024-01-01"}
        data = {"cast": [{**movie, "character": "Lead"}, show, {**movie, "character": "Double"},
                         {**movie, "id": 2, "adult": True}], "crew": [{**movie, "id": 3}]}
        with patch("app.catalog.tmdb_get", return_value=data) as fetch:
            response = self.client.get("/api/catalog/people/7/credits")
        fetch.assert_called_once_with("/person/7/combined_credits")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([(item["name"], item["characters"]) for item in response.json()["items"]],
                         [("Show", []), ("Movie", ["Lead", "Double"])])

    def test_person_crew_credits_filter_by_role(self):
        show = {"id": 1, "media_type": "tv", "name": "Created show", "job": "Creator"}
        movie = {"id": 1, "media_type": "movie", "title": "Directed movie", "job": "Director"}
        data = {"cast": [{"id": 2, "media_type": "tv", "name": "Acted in"}],
                "crew": [show, movie, movie, {**show, "id": 3, "job": "Executive Producer"}]}
        with patch("app.catalog.tmdb_get", return_value=data):
            for role, name in (("creator", "Created show"), ("director", "Directed movie")):
                with self.subTest(role=role):
                    response = self.client.get("/api/catalog/people/7/credits", params={"role": role})
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual([item["name"] for item in response.json()["items"]], [name])

    def test_actor_profile_returns_biography_and_optional_facts(self):
        with patch("app.catalog.tmdb_get", return_value={
            "id": 7, "name": "Actor", "biography": "A biography.", "birthday": "1973-04-03",
            "place_of_birth": "Santa Cruz", "profile_path": "/portrait.jpg",
        }) as fetch:
            response = self.client.get("/api/catalog/people/7")
        fetch.assert_called_once_with("/person/7")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {
            "id": 7, "name": "Actor", "biography": "A biography.", "birthday": "1973-04-03",
            "deathday": None, "place_of_birth": "Santa Cruz", "profile_path": "/portrait.jpg",
        })


if __name__ == "__main__":
    unittest.main()
