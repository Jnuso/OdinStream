"""Journal requests never infer unwatched episodes or trust supplied catalog data."""

from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from pydantic import ValidationError

from app.errors import APIError
from app.tracking import EpisodeBatch, episode_metadata


class BatchTest(TestCase):
    def setUp(self):
        self.body = {"tmdb_id": 1, "season_number": 3,
                     "episodes": [{"id": uuid4(), "episode_number": n} for n in [3, 1]]}

    def test_omitted_and_unknown_dates_are_distinct(self):
        current = EpisodeBatch(**self.body).watches()
        self.assertEqual([w.episode_number for w in current], [1, 3])
        self.assertTrue(all("watched_at" not in w.model_fields_set for w in current))
        unknown = EpisodeBatch(**self.body, watched_at=None).watches()
        self.assertTrue(all("watched_at" in w.model_fields_set and w.watched_at is None for w in unknown))

    def test_strict_bounds_and_calendar(self):
        for changes in [{"tmdb_id": True}, {"season_number": -1}, {"watched_at": "2020-01-01"},
                        {"watched_at": datetime.now(timezone.utc) + timedelta(days=1)},
                        {"episodes": [{"id": uuid4(), "episode_number": n} for n in range(1, 102)]},
                        {"episodes": [{"id": uuid4(), "episode_number": 5, "minutes": 100}]}]:
            with self.subTest(changes=changes), self.assertRaises(ValidationError):
                EpisodeBatch(**{**self.body, **changes})

    @patch("app.tracking.tmdb_get")
    def test_unreleased_or_wrong_season_blocks_entire_selection(self, catalog):
        batch = EpisodeBatch(**self.body).watches()
        for extra, boundary in [({"air_date": "2999-01-01"}, (3, 3)), ({}, (3, 2)), ({"season_number": 4}, (3, 3))]:
            catalog.return_value = {"episodes": [{"episode_number": 1}, {"episode_number": 3, **extra}]}
            with self.subTest(extra=extra), self.assertRaises(APIError) as error:
                episode_metadata(batch, {"release_boundary": (*boundary, None)})
            self.assertEqual(error.exception.status_code, 422)
        catalog.return_value = {"episodes": [{"episode_number": 3}, {"episode_number": 1}]}
        rows = episode_metadata(batch, {"release_boundary": (3, 3, None)})
        self.assertEqual([row["episode_number"] for row in rows], [1, 3])
