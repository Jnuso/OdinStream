"""Check eviction and expiry of cached recommendations."""

import unittest
from unittest.mock import patch

from app.recommendation_cache import RecommendationCache


class RecommendationCacheTest(unittest.TestCase):
    def test_capacity_evicts_least_recently_used_viewer_and_ignores_late_result(self):
        key = (False, 10)
        cache = RecommendationCache(max_viewers=2)
        recent, _ = cache.read("recent-viewer", key)
        result = {"items": ["still cached"]}
        cache.store("recent-viewer", key, recent, result)
        pending, _ = cache.read("idle-viewer", key)
        self.assertEqual(cache.read("recent-viewer", key)[1], result)

        cache.read("new-viewer", key)

        self.assertEqual(cache.read("recent-viewer", key)[1], result)
        retry, cached = cache.read("idle-viewer", key)
        self.assertIsNot(retry, pending)
        self.assertIsNone(cached)
        cache.store("idle-viewer", key, pending, {"items": ["stale"]})
        self.assertIsNone(cache.read("idle-viewer", key)[1])

        fresh = {"items": ["fresh"]}
        cache.store("idle-viewer", key, retry, fresh)
        self.assertEqual(cache.read("idle-viewer", key)[1], fresh)

    def test_expiration_preserves_other_options_for_the_same_viewer(self):
        cache = RecommendationCache(ttl=10)
        general, streaming = (False, 10), (True, 10)
        result = {"items": []}
        with patch("app.recommendation_cache.monotonic", return_value=100) as clock:
            viewer, _ = cache.read("viewer", general)
            cache.store("viewer", general, viewer, result)
            clock.return_value = 105
            cache.store("viewer", streaming, viewer, result)

            clock.return_value = 109
            self.assertEqual(cache.read("viewer", general)[1], result)
            clock.return_value = 110
            self.assertIsNone(cache.read("viewer", general)[1])
            self.assertEqual(cache.read("viewer", streaming)[1], result)
