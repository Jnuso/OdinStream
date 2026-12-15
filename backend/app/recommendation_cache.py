"""Bounded process-local cache for complete recommendation results."""

from collections import OrderedDict
from threading import Lock
from time import monotonic

CacheKey = tuple[bool, int, str | None]


class RecommendationCache:
    def __init__(self, *, ttl: float = 180, max_viewers: int = 256):
        self._ttl = ttl
        self._max_viewers = max_viewers
        self._lock = Lock()
        self._viewers: OrderedDict[str, dict[CacheKey, tuple[float, dict]]] = OrderedDict()

    def read(self, viewer_id: str, key: CacheKey) -> tuple[dict, dict | None]:
        with self._lock:
            viewer = self._viewers.setdefault(viewer_id, {})
            self._viewers.move_to_end(viewer_id)
            if len(self._viewers) > self._max_viewers:
                self._viewers.popitem(last=False)
            entry = viewer.get(key)
            if entry is not None:
                expires, result = entry
                if expires > monotonic():
                    return viewer, result
                del viewer[key]
            return viewer, None

    def store(self, viewer_id: str, key: CacheKey, viewer: dict, result: dict) -> None:
        with self._lock:
            # A request started before a write or eviction may finish afterward.
            if self._viewers.get(viewer_id) is viewer and key not in viewer:
                viewer[key] = (monotonic() + self._ttl, result)

    def invalidate(self, viewer_id: str) -> None:
        with self._lock:
            self._viewers.pop(viewer_id, None)


recommendation_cache = RecommendationCache()
