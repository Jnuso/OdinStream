import time
import unittest
from concurrent.futures import Future
from decimal import Decimal
from unittest.mock import Mock, patch
from uuid import uuid4

import jwt
from fastapi.testclient import TestClient

from app.errors import APIError
from app.library import library_store
from app.main import app
from app.settings import Settings, get_settings
from app.viewing_stats import summarize_catalog


class ViewingStatsTest(unittest.TestCase):
    def setUp(self):
        self.user_id = str(uuid4())
        self.settings = Settings("https://fixture.supabase.co", "viewing-stats-test-key-at-least-32-bytes", "", ())
        token = jwt.encode({"sub": self.user_id, "aud": "authenticated", "iss": self.settings.issuer,
                            "exp": int(time.time()) + 60, "role": "authenticated"}, self.settings.jwt_secret,
                           algorithm="HS256")
        self.headers = {"Authorization": f"Bearer {token}"}
        self.client = TestClient(app, client=(self.id(), 50000))
        self.library = Mock()
        self.addCleanup(app.dependency_overrides.clear)
        app.dependency_overrides[get_settings] = lambda: self.settings
        app.dependency_overrides[library_store] = lambda: self.library

    def test_catalog_gaps_preserve_private_totals_and_rating_distribution(self):
        totals = {"total_titles": 4, "movies": 2, "shows": 2}
        self.library.run.side_effect = [[
            {**totals, "media_type": "movie", "tmdb_id": 1, "completed": True, "episodes": 0, "specials": 0},
            {**totals, "media_type": "tv", "tmdb_id": 2, "completed": True, "episodes": 2, "specials": 1},
            {**totals, "media_type": "tv", "tmdb_id": 3, "completed": False, "episodes": 2, "specials": 0},
            {**totals, "media_type": "movie", "tmdb_id": 4, "completed": True, "episodes": 0, "specials": 0},
        ], [{"rating": Decimal("4.5"), "count": 2}]]

        def metadata(path, **_):
            if path == "/movie/1":
                return {"runtime": 100, "genres": [{"name": "Drama"}, {"name": "Drama"}]}
            if path == "/tv/2":
                return {"number_of_episodes": 8, "episode_run_time": [30], "genres": [{"name": "Drama"}]}
            if path == "/tv/3":
                return {"number_of_episodes": 12, "last_episode_to_air": {"runtime": 45}, "genres": [{"name": "Comedy"}]}
            raise APIError(503, "catalog_unavailable", "unavailable")

        self.assertEqual(self.client.get("/api/me/stats").status_code, 401)
        with (patch("app.viewing_stats.cached_tmdb_response", return_value=None),
              patch("app.viewing_stats.tmdb_get", side_effect=metadata)):
            response = self.client.get("/api/me/stats", headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        self.assertEqual(response.json(), {
            "titles": 4, "movies": 2, "shows": 2, "ratings": [{"stars": 4.5, "count": 2}], "next_offset": None,
            "catalog": {"minutes": 460, "runtime_titles": 3, "genre_titles": 3,
                        "genres": [{"name": "Comedy", "count": 1}, {"name": "Drama", "count": 2}]},
        })
        self.assertEqual(self.library.run.call_args_list[0].args[2][:2], (self.user_id, self.user_id))

    def test_an_empty_history_still_returns_ratings_without_catalog_access(self):
        self.library.run.side_effect = [[], [{"rating": 4, "count": 1}]]
        with patch("app.viewing_stats.tmdb_get") as get_title:
            response = self.client.get("/api/me/stats", headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["ratings"], [{"stars": 4.0, "count": 1}])
        self.assertEqual(response.json()["titles"], 0)
        get_title.assert_not_called()

    def test_history_shrinking_between_pages_returns_reload_error(self):
        self.library.run.return_value = []
        with patch("app.viewing_stats.get_catalog_executor") as executor:
            response = self.client.get("/api/me/stats", params={"offset": 40}, headers=self.headers)

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["error"], "stats_page_not_found")
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        self.assertEqual(self.library.run.call_count, 1)
        self.assertEqual(self.library.run.call_args.args[2][-1], 40)
        executor.assert_not_called()

    def test_catalog_deadline_keeps_completed_enrichment_and_private_totals(self):
        rows = [{"media_type": "movie", "tmdb_id": title_id, "total_titles": 2, "movies": 2, "shows": 0}
                for title_id in (1, 2)]
        self.library.run.side_effect = [rows, []]
        completed, queued = Future(), Future()
        completed.set_result((90, {"Drama"}))
        executor = Mock()
        executor.submit.side_effect = [completed, queued]

        with (
            patch("app.viewing_stats.get_catalog_executor", return_value=executor),
            patch("app.viewing_stats.monotonic", side_effect=[10, 11]),
            patch("app.viewing_stats.wait", return_value=({completed}, {queued})) as wait,
        ):
            response = self.client.get("/api/me/stats", headers=self.headers)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["titles"], 2)
        self.assertEqual(response.json()["catalog"], {
            "minutes": 90, "runtime_titles": 1, "genre_titles": 1, "genres": [{"name": "Drama", "count": 1}],
        })
        wait.assert_called_once_with([completed, queued], timeout=3.0)
        self.assertTrue(queued.cancelled())

    def test_catalog_shutdown_keeps_completed_results_when_submission_stops(self):
        completed, canceled = Future(), Future()
        completed.set_result((90, set()))
        canceled.cancel()
        executor = Mock()
        executor.submit.side_effect = [completed, canceled, RuntimeError("executor shut down")]
        rows = [{"tmdb_id": title_id} for title_id in (1, 2, 3)]
        with (
            patch("app.viewing_stats.get_catalog_executor", return_value=executor),
            patch("app.viewing_stats.wait", return_value=({completed, canceled}, set())),
        ):
            result = summarize_catalog(rows)

        self.assertEqual(result, {"minutes": 90, "runtime_titles": 1, "genre_titles": 0, "genres": []})
