import time
import unittest
from decimal import Decimal
from unittest.mock import Mock, patch
from uuid import uuid4

import jwt
from fastapi.testclient import TestClient

from app.errors import APIError
from app.library import library_store
from app.main import app
from app.settings import Settings, get_settings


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
