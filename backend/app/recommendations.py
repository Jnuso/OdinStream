"""Recommend unseen titles from the authenticated viewer's tastes and activity."""

from __future__ import annotations

from collections import Counter
from concurrent.futures import wait
from dataclasses import dataclass, replace
from itertools import islice
import logging
from threading import Lock
from time import monotonic
from typing import Iterable, Literal

from fastapi import APIRouter, Depends, Query

from app.accounts import current_user, preference_store
from app.auth import AuthenticatedUser
from app.catalog import (
    TMDBEvent,
    cached_title_seed_sections,
    cached_tmdb_response,
    merge_streaming_providers,
    needs_provider_catalog,
    router as catalog_router,
    streaming_provider_ids,
    subscription_names,
    summarize,
    tmdb_get,
)
from app.errors import APIError
from app.favorite_people import Config, favorite_connection
from app.library import PostgresLibraryStore, library_store
from app.movielens import movie_matches
from app.preferences import PostgresPreferenceStore
from app.recommendation_cache import recommendation_cache
from app.recommendation_signals import (
    DIVERSITY_LOOKAHEAD,
    LOW_RATING_PENALTY,
    MAX_FAVORITE_SEEDS,
    MAX_RECENT_RATINGS,
    Candidate,
    Reason,
    TitleEvidence,
    TitleKey,
    TitleMatch,
    TitleSeed,
    order_candidates,
    score_title_evidence,
    select_title_seeds,
    title_key,
    title_match_strength,
    title_matches,
)
from app.settings import Settings
from app.social import PostgresSocialStore
from app.tmdb_resilience import get_catalog_executor

router = APIRouter(prefix="/api/me", tags=["recommendations"])
logger = logging.getLogger("uvicorn.error.odinstream.recommendations")

MAX_TMDB_CALLS = 16
MAX_CACHED_TMDB_LOOKUPS = 48
MAX_CACHE_PROBES_PER_STAGE = 64
MAX_DISCOVER_PAGES = 6
MIN_REFILL_LOOKUPS = 2
AUDIENCE_PAIR_LOOKUPS = 2
STREAMING_VERIFICATION_RESERVE = 4
STREAMING_SOURCE_SAMPLE = 2
MAX_GENERAL_REFILL_ROUNDS = 2
DISCOVER_MIN_VOTES = 50
STREAMING_FALLBACK_MIN_VOTES = 10
TMDB_DEADLINE_SECONDS = 3.0
PROVIDER_CATALOG_RESERVED_TIME_FRACTION = 0.55
PRIMARY_FALLBACK_TIME_FRACTION = 0.30
FINAL_FALLBACK_TIME_FRACTION = 0.15
MAX_PEOPLE_LOOKUPS = 3
MAX_INFERRED_PAGES = 3
MAX_GENRE_FALLBACK_SEEDS = 2
MAX_UNFILTERED_GENRE_REFILL_PAGES = 2
MAX_MATCHES_PER_SEED = 8
CHILDREN_GENRE = 10762
AUDIENCE_RATINGS = {
    "tv": {"TV-Y": 0, "TV-Y7": 0, "TV-Y7-FV": 0, "TV-G": 0, "TV-PG": 1, "TV-14": 2, "TV-MA": 2},
    "movie": {"G": 0, "PG": 1, "PG-13": 2, "R": 2, "NC-17": 2},
}

GENRE_IDS: dict[str, dict[str, int]] = {
    "movie": {
        "Action": 28, "Adventure": 12, "Animation": 16, "Comedy": 35, "Crime": 80,
        "Documentary": 99, "Drama": 18, "Family": 10751, "Fantasy": 14, "History": 36,
        "Horror": 27, "Music": 10402, "Mystery": 9648, "Romance": 10749,
        "Science Fiction": 878, "Thriller": 53, "TV Movie": 10770, "War": 10752, "Western": 37,
    },
    "tv": {
        "Action & Adventure": 10759, "Animation": 16, "Comedy": 35, "Crime": 80,
        "Documentary": 99, "Drama": 18, "Family": 10751, "Kids": 10762, "Mystery": 9648,
        "News": 10763, "Reality": 10764, "Sci-Fi & Fantasy": 10765, "Soap": 10766,
        "Talk": 10767, "War & Politics": 10768, "Western": 37,
        # Keep the existing TV matches for previously supported broad selections.
        "Action": 10759, "Fantasy": 10765, "Science Fiction": 10765,
    },
}

HOME_GENRES = {
    "movie": ("Action", "Comedy", "Drama", "Animation", "Thriller", "Adventure"),
    "tv": ("Crime", "Comedy", "Sci-Fi & Fantasy", "Drama", "Animation", "Mystery"),
}
HOME_ROWS_PER_TYPE = 3
HOME_ROW_SIZE = 12

@dataclass(frozen=True)
class TMDBQuery:
    path: str
    params: tuple[tuple[str, str | int], ...] = ()


class RecommendationLookups:
    """Run prioritized, deduplicated TMDB lookups within one request budget."""

    def __init__(self) -> None:
        self.deadline: float | None = None
        self.results: dict[TMDBQuery, dict | None] = {}
        self.errors: dict[TMDBQuery, str] = {}
        self.movielens_unavailable = False
        self.upstream_slots = 0
        self.reused_cache_entries = 0
        self.deadline_expirations = 0
        self._events: Counter[TMDBEvent] = Counter()
        self._event_lock = Lock()

    def _record_event(self, event: TMDBEvent) -> None:
        with self._event_lock:
            self._events[event] += 1

    def _fetch(self, query: TMDBQuery, deadline: float) -> tuple[dict | None, str | None]:
        time_left = deadline - monotonic()
        if time_left <= 0:
            return None, None
        try:
            data = tmdb_get(query.path, dict(query.params) or None, timeout=time_left, on_event=self._record_event)
            return data, None
        except APIError as error:
            return None, error.error

    def can_try_standalone(self, query: TMDBQuery) -> bool:
        return self.results.get(query) is not None or self.errors.get(query) == "catalog_upstream_error"

    def reuse_cached(self, queries: Iterable[TMDBQuery], *, seed_sections: bool = False) -> None:
        missing = (query for query in queries if query not in self.results)
        for query in islice(missing, MAX_CACHE_PROBES_PER_STAGE):
            if self.reused_cache_entries >= MAX_CACHED_TMDB_LOOKUPS:
                break
            params = dict(query.params)
            cached = cached_tmdb_response(query.path, params or None)
            if cached is None and seed_sections:
                media_type = query.path.split("/")[1]
                cached = cached_title_seed_sections(query.path, rating_endpoint(media_type))
            elif cached is None and "watch/providers" in str(params.get("append_to_response", "")).split(","):
                # Availability can be reused even when the audience or collection is still unknown.
                providers = cached_tmdb_response(f"{query.path}/watch/providers", None)
                if available_on_services(providers, set()) is not None:
                    cached = {"watch/providers": providers}
            if cached is not None:
                self.results[query] = cached
                self.reused_cache_entries += 1

    def available_upstream(self, reserve: int) -> int:
        return max(0, MAX_TMDB_CALLS - self.upstream_slots - reserve)

    def fetch(self, queries: Iterable[TMDBQuery], *, reserve: int = 0,
              reserve_time_fraction: float = 0.0) -> dict[TMDBQuery, dict | None]:
        if self.deadline is None:
            self.deadline = monotonic() + TMDB_DEADLINE_SECONDS
        unique = dict.fromkeys(queries)
        self.reuse_cached(unique)
        scheduled = list(islice((query for query in unique if query not in self.results), self.available_upstream(reserve)))
        deadline = self.deadline - TMDB_DEADLINE_SECONDS * reserve_time_fraction
        if scheduled and monotonic() < deadline:
            pool = get_catalog_executor()
            futures = {pool.submit(self._fetch, query, deadline): query for query in scheduled}
            self.upstream_slots += len(scheduled)
            done, pending = wait(futures, timeout=max(0, deadline - monotonic()))
            for future in done:
                query = futures[future]
                data, error = future.result()
                self.results[query] = data
                if error is not None:
                    self.errors[query] = error
            self.deadline_expirations += len(pending)
            for future in pending:
                future.cancel()
                self.results[futures[future]] = None
        return {query: self.results.get(query) for query in unique}

    def log_summary(self, *, streaming_only: bool, limit: int, result: dict | None, status: int, started: float,
                    result_cache_hit: bool = False) -> None:
        with self._event_lock:
            events = self._events.copy()
        count = 0 if result is None else (
            sum(len(row["items"]) for row in result["rows"]) if "rows" in result else len(result["items"])
        )
        logger.info(
            "recommendations status=%d streaming_only=%s basis=%s requested=%d result_count=%d "
            "duration_ms=%.2f lookup_count=%d upstream_requests=%d cache_hits=%d "
            "upstream_timeouts=%d upstream_rate_limits=%d deadline_expirations=%d shared_lookups=%d shared_timeouts=%d "
            "availability_incomplete=%s result_cache_hit=%s",
            status, streaming_only, result["basis"] if result is not None else "unavailable", limit, count,
            (monotonic() - started) * 1000, len(self.results), events["upstream"],
            self.reused_cache_entries + events["cache"], events["timeout"], events["rate_limited"], self.deadline_expirations,
            events["shared"], events["shared_timeout"], bool(result and result.get("availability_incomplete")), result_cache_hit,
        )


def excluded_titles(rows: Iterable[dict]) -> set[tuple[str, int]]:
    return {title_key(row) for row in rows}


class CandidateExclusions:
    """Check each candidate against the viewer's full history once per request."""

    def __init__(self, library: PostgresLibraryStore, viewer_id: str, blocked: set[TitleKey]) -> None:
        self.library = library
        self.viewer_id = viewer_id
        self.blocked = blocked
        self.checked = blocked.copy()

    def check(self, keys: Iterable[TitleKey]) -> None:
        unseen = set(keys) - self.checked
        if unseen:
            self.blocked.update(self.library.excluded_candidates(self.viewer_id, unseen))
            self.checked.update(unseen)

    def check_pages(self, pages: Iterable[tuple[dict | None, str | None]]) -> None:
        self.check(key for page, media_type in pages for key, _ in title_items(page, media_type))


def response_rows(data: dict | None, field: str = "results") -> list | None:
    rows = data.get(field) if data is not None else None
    return rows if isinstance(rows, list) else None


def detail_genre_ids(details: dict | None) -> list[int]:
    return list(dict.fromkeys(row["id"] for row in response_rows(details, "genres") or ()
                              if isinstance(row, dict) and type(row.get("id")) is int and row["id"] > 0))


def audience(media_type: str, genre_ids: Iterable[int], metadata: dict) -> int | None:
    if CHILDREN_GENRE in genre_ids:
        return 0
    region_key = "iso_3166_1"
    ratings = []
    for region in response_rows(metadata) or ():
        if not isinstance(region, dict) or region.get(region_key) != "US":
            continue
        if media_type == "tv":
            ratings.append(region.get("rating"))
        else:
            ratings.extend(release.get("certification") for release in response_rows(region, "release_dates") or ()
                           if isinstance(release, dict))
    return max((AUDIENCE_RATINGS[media_type][rating] for rating in ratings
                if isinstance(rating, str) and rating in AUDIENCE_RATINGS[media_type]), default=None)


def rating_endpoint(media_type: str) -> str:
    return "content_ratings" if media_type == "tv" else "release_dates"


def rating_query(key: TitleKey) -> TMDBQuery:
    return TMDBQuery(f"/{key[0]}/{key[1]}/{rating_endpoint(key[0])}")


def details_with(key: TitleKey, *resources: str) -> TMDBQuery:
    return TMDBQuery(f"/{key[0]}/{key[1]}", (("append_to_response", ",".join(resources)),))


def appended_results(data: dict, resource: str, result_type: type) -> dict | None:
    payload = data.get(resource)
    return payload if isinstance(payload, dict) and isinstance(payload.get("results"), result_type) else None


def recommendations_query(key: TitleKey) -> TMDBQuery:
    return TMDBQuery(f"/{key[0]}/{key[1]}/recommendations")


def watch_providers_query(key: TitleKey) -> TMDBQuery:
    return TMDBQuery(f"/{key[0]}/{key[1]}/watch/providers")


def available_on_services(data: dict | None, provider_ids: set[int]) -> bool | None:
    regions = (data or {}).get("results")
    if not isinstance(regions, dict):
        return None
    region = regions.get("US", {})
    if not isinstance(region, dict):
        return None
    providers = region.get("flatrate", [])
    if not isinstance(providers, list):
        return None

    incomplete = False
    for provider in providers:
        provider_id = provider.get("provider_id") if isinstance(provider, dict) else None
        if type(provider_id) is not int or provider_id <= 0:
            incomplete = True
        elif provider_id in provider_ids:
            return True
    return None if incomplete else False


def resolve_recommendation_services(selected: list[str], lookups: RecommendationLookups) -> tuple[set[int], bool]:
    if not needs_provider_catalog(selected):
        return streaming_provider_ids(selected), False

    queries = [TMDBQuery(f"/watch/providers/{kind}", (("watch_region", "US"),)) for kind in ("movie", "tv")]
    pages = lookups.fetch(queries, reserve_time_fraction=PROVIDER_CATALOG_RESERVED_TIME_FRACTION)
    usable = [data for data in pages.values() if data is not None and response_rows(data) is not None]
    catalog = merge_streaming_providers(usable)
    return streaming_provider_ids(selected, catalog=catalog), len(usable) < len(pages)


def genre_requests(genres: list[str]) -> list[tuple[str, str, int]]:
    """Map selected genres to distinct movie and TV Discover requests."""
    requests: list[tuple[str, str, int]] = []
    seen: set[tuple[str, int]] = set()
    for genre in genres:
        for media_type, mapping in GENRE_IDS.items():
            genre_id = mapping.get(genre)
            if genre_id is None or (media_type, genre_id) in seen:
                continue
            seen.add((media_type, genre_id))
            requests.append((media_type, genre, genre_id))
    return requests


def group_discover_genres(genre_keys: Iterable[tuple[str, int]]) -> list[tuple[str, str | int | None]]:
    groups: dict[str, set[int]] = {}
    for media_type, genre_id in genre_keys:
        groups.setdefault(media_type, set()).add(genre_id)
    return [(media_type, next(iter(ids)) if len(ids) == 1 else "|".join(map(str, sorted(ids))))
            for media_type, ids in sorted(groups.items())]


def preferred_discover_requests(manual: list[tuple[str, str, int]], inferred_genres: Counter[tuple[str, int]],
                                streaming_only: bool) -> list[tuple[str, str | int | None]]:
    manual_genres = [(media_type, genre_id) for media_type, _, genre_id in manual]
    manual_keys = set(manual_genres)
    inferred = [key for key in sorted(inferred_genres, key=lambda key: (-inferred_genres[key], key))
                if key not in manual_keys][:MAX_INFERRED_PAGES]
    if streaming_only:
        return group_discover_genres([*manual_genres, *inferred]) or [("movie", None), ("tv", None)]

    manual_slots = MAX_DISCOVER_PAGES - len(inferred)
    if len(manual_genres) <= manual_slots:
        return [*manual_genres, *inferred]

    # Keep dedicated pages for the earliest preferences and include the rest
    # in one OR query per media type so the request cap cannot drop a genre.
    media_types = {media_type for media_type, _ in manual_genres}
    dedicated = manual_slots - len(media_types)
    return [*manual_genres[:dedicated], *group_discover_genres(manual_genres[dedicated:]), *inferred]


def discover_query(media_type: str, genre_filter: str | int | None, providers: str, *,
                   min_votes: int = DISCOVER_MIN_VOTES, page: int = 1) -> TMDBQuery:
    params: dict[str, str | int] = {"sort_by": "popularity.desc", "vote_count.gte": min_votes, "include_adult": "false"}
    if page != 1:
        params["page"] = page
    if genre_filter is not None:
        params["with_genres"] = genre_filter
    if providers:
        params.update(watch_region="US", with_watch_providers=providers, with_watch_monetization_types="flatrate")
    return TMDBQuery(f"/discover/{media_type}", tuple(sorted(params.items())))


def next_discover_page(query: TMDBQuery, result: dict | None) -> TMDBQuery | None:
    if result is None or response_rows(result) is None:
        return None
    params = dict(query.params)
    current_page = int(params.get("page", 1))
    total_pages = result.get("total_pages")
    if type(total_pages) is not int or total_pages <= current_page:
        return None
    params["page"] = current_page + 1
    return TMDBQuery(query.path, tuple(sorted(params.items())))


def favorite_signals(user: AuthenticatedUser, settings: Settings) -> tuple[list[dict], list[dict]]:
    if not settings.database_url:
        return [], []
    with favorite_connection(settings, user) as conn:
        titles = conn.execute("""
            select f.media_type, f.tmdb_id, f.name, f.genre_ids from public.favorite_titles f
            where f.user_id = %s and coalesce((
                select d.rating from public.show_ratings d
                where d.user_id=f.user_id and f.media_type='tv' and d.tmdb_id=f.tmdb_id
            ), (
                select avg(current_scores.rating) from (
                    select distinct on (season_number, episode_number) w.rating
                    from public.watch_events w where w.user_id=f.user_id and w.rating is not null
                    and (w.media_type,w.tmdb_id)=(f.media_type,f.tmdb_id)
                    order by season_number,episode_number,watch_order desc
                ) current_scores
            ), (
                select p.rating*2 from public.posts p where p.user_id = f.user_id and p.season_number is null
                and (p.media_type, p.tmdb_id) = (f.media_type, f.tmdb_id)
            ),10)>4
            order by f.created_at desc, f.media_type, f.tmdb_id limit %s
        """, (user.id, MAX_FAVORITE_SEEDS)).fetchall()
        people = conn.execute("""
            select tmdb_person_id as id, name from public.favorite_people
            where user_id = %s order by created_at desc, tmdb_person_id desc limit %s
        """, (user.id, MAX_PEOPLE_LOOKUPS)).fetchall()
    return titles, people


def rating_signals(user: AuthenticatedUser, settings: Settings) -> list[dict]:
    if not settings.database_url:
        return []
    return PostgresSocialStore(settings.database_url).own_ratings(user.id, MAX_RECENT_RATINGS)


def title_genres(seeds: list[TitleSeed]) -> Counter[tuple[str, int]]:
    return Counter((seed.key[0], genre_id) for seed in seeds for genre_id in seed.genre_ids)


def person_candidates(credits: dict) -> dict[tuple[str, int], dict]:
    acting = response_rows(credits, "cast") or ()
    crew = [credit for credit in response_rows(credits, "crew") or ()
            if isinstance(credit, dict) and credit.get("job") in ("Director", "Creator", "Created By")]
    items = {}
    for key, item in title_items({"results": [*acting, *crew]}):
        items.setdefault(key, item)
    return items


def title_items(data: dict | None, media_type: str | None = None) -> Iterable[tuple[tuple[str, int], dict]]:
    for item in response_rows(data) or ():
        if not isinstance(item, dict) or item.get("adult"):
            continue
        reported_type = item.get("media_type")
        if media_type and reported_type is not None and reported_type != media_type:
            continue
        title_type = media_type or reported_type
        title_id = item.get("id")
        label = item.get("title" if title_type == "movie" else "name")
        if (title_type in ("movie", "tv") and type(title_id) is int and 0 < title_id <= 9_223_372_036_854_775_807
                and isinstance(label, str) and label.strip()):
            yield (title_type, title_id), item


def eligible_related_titles(data: dict, media_type: str, excluded: set[TitleKey]) -> Iterable[tuple[TitleKey, dict]]:
    seen: set[TitleKey] = set()
    for key, item in title_items(data, media_type):
        if key in excluded or key in seen:
            continue
        seen.add(key)
        yield key, item
        if len(seen) == MAX_MATCHES_PER_SEED:
            break


def add_candidate(candidates: dict[TitleKey, Candidate], key: TitleKey, item: dict,
                  *, prefer_incoming: bool = False) -> Candidate:
    candidate = candidates.get(key)
    if candidate is None:
        candidate = Candidate(key, item)
        candidates[key] = candidate
    else:
        candidate.merge_catalog_item(item, prefer_incoming=prefer_incoming)
    candidate.record_collection(item)
    genres = item.get("genre_ids")
    if isinstance(genres, list):
        candidate.genre_ids.update(genre for genre in genres if type(genre) is int)
    return candidate


def score_genre_matches(candidate: Candidate, preferences: list[tuple[str, str, int]], *,
                        scored_genres: set[int] | None = None) -> None:
    genre_ids = candidate.genre_ids if scored_genres is None else candidate.genre_ids - scored_genres
    for media_type, label, genre_id in preferences:
        if candidate.key[0] == media_type and genre_id in genre_ids:
            candidate.add_signal(1, Reason(label, "genre"), direct=True)


def add_people_candidates(candidates: dict[TitleKey, Candidate], people_with_credits: Iterable[tuple[dict, dict]],
                          exclusions: CandidateExclusions, manual: list[tuple[str, str, int]]) -> set[TitleKey]:
    people_with_titles = [(person, person_candidates(credits)) for person, credits in people_with_credits]
    exclusions.check(key for _, titles in people_with_titles for key in titles)
    new_titles: set[TitleKey] = set()
    for person, titles in people_with_titles:
        for key, item in titles.items():
            if key in exclusions.blocked:
                continue
            existing = candidates.get(key)
            scored_genres = existing.genre_ids.copy() if existing is not None else None
            candidate = add_candidate(candidates, key, item)
            candidate.add_signal(1, Reason(person["name"], "favorite_person"), group=("person", person["id"]), direct=True)
            score_genre_matches(candidate, manual, scored_genres=scored_genres)
            if existing is None:
                new_titles.add(key)
    return new_titles


def refill_streaming_candidates(candidates: dict[TitleKey, Candidate], unavailable_titles: set[TitleKey],
                                manual: list[tuple[str, str, int]], providers: str,
                                initial_pages: dict[str, tuple[TMDBQuery, dict | None]],
                                unverified: dict[TitleKey, Candidate], negative_matches: set[TitleKey],
                                lookups: RecommendationLookups, limit: int, *, seeds: list[TitleSeed],
                                exclusions: CandidateExclusions) -> bool:
    related_titles = {key for key, candidate in unverified.items() if candidate.related_seeds and key not in negative_matches}

    def add_page(media_type: str, query: TMDBQuery, page: dict) -> None:
        params = dict(query.params)
        genre_filter = params.get("with_genres")
        lowered_vote_floor = int(params["vote_count.gte"]) < STREAMING_FALLBACK_MIN_VOTES
        for key, item in title_items(page, media_type):
            if key in unavailable_titles or key in exclusions.blocked:
                continue
            if lowered_vote_floor and key not in related_titles:
                votes = item.get("vote_count")
                if type(votes) is not int or votes < STREAMING_FALLBACK_MIN_VOTES:
                    continue
            recovered = unverified.pop(key, None)
            if recovered is not None:
                candidates[key] = recovered
            existing = candidates.get(key)
            scored_genres = existing.genre_ids.copy() if existing is not None else None
            candidate = add_candidate(candidates, key, item, prefer_incoming=recovered is not None)
            if isinstance(genre_filter, int):
                candidate.genre_ids.add(genre_filter)
            score_genre_matches(candidate, manual, scored_genres=scored_genres)

    # Give productive genre searches first claim on one of the refill calls.
    preferred_queries: dict[str, TMDBQuery] = {}
    productive_media: set[str] = set()
    broad_pages: dict[str, dict | None] = {}
    for media_type, (query, page) in initial_pages.items():
        if "with_genres" in dict(query.params):
            next_query = next_discover_page(query, page)
            if next_query is not None:
                preferred_queries[media_type] = next_query
                if any(key in candidates and key not in negative_matches for key, _ in title_items(page, media_type)):
                    productive_media.add(media_type)
        else:
            broad_pages[media_type] = page
    preferred_order = sorted(preferred_queries, key=lambda media_type: media_type not in productive_media)
    preferred_pages = lookups.fetch((preferred_queries[media_type] for media_type in preferred_order),
                                     reserve=1 if productive_media else MIN_REFILL_LOOKUPS,
                                     reserve_time_fraction=FINAL_FALLBACK_TIME_FRACTION)
    exclusions.check_pages((preferred_pages[query], media_type) for media_type, query in preferred_queries.items())
    incomplete = False
    for media_type, query in preferred_queries.items():
        page = preferred_pages[query]
        if page is not None and response_rows(page) is not None:
            add_page(media_type, query, page)
        elif query in lookups.results:
            incomplete = True

    # A tight budget may only leave one general search. Prefer the viewer's
    # genre selections when they point to a single medium, then title activity.
    manual_media = {media_type for media_type, _, _ in manual}
    selected_medium = next(iter(manual_media)) if len(manual_media) == 1 else None
    seed_weights: Counter[str] = Counter()
    for seed in seeds:
        seed_weights[seed.key[0]] += seed.direct_points
    confirmed_matches = Counter(candidate.key[0] for candidate in candidates.values()
                                if candidate.key not in negative_matches and (candidate.reason or candidate.related_seeds))
    media_order = sorted(("movie", "tv"), key=lambda kind: (
        kind != selected_medium, -seed_weights[kind], -confirmed_matches[kind],
    ))
    minimum_votes = dict.fromkeys(media_order, STREAMING_FALLBACK_MIN_VOTES)
    low_vote_counts: Counter[str] = Counter()
    # A direct title match can make a low-vote candidate worth checking in the same subscription search.
    for key in related_titles & unverified.keys():
        votes = unverified[key].item.get("vote_count")
        if type(votes) is int and 0 <= votes < STREAMING_FALLBACK_MIN_VOTES:
            low_vote_counts[key[0]] += 1
            minimum_votes[key[0]] = min(minimum_votes[key[0]], votes)
    if lookups.available_upstream(0) == 1:
        open_slots = limit - len(candidates.keys() - negative_matches)
        # A broader page can crowd out generic picks when only a few related titles benefit.
        for media_type in media_order:
            if low_vote_counts[media_type] < open_slots:
                minimum_votes[media_type] = STREAMING_FALLBACK_MIN_VOTES
    queries = {
        media_type: next_discover_page(discover_query(media_type, None, providers), broad_pages.get(media_type))
        or discover_query(media_type, None, providers, min_votes=minimum_votes[media_type])
        for media_type in media_order
    }
    for _ in range(MAX_GENERAL_REFILL_ROUNDS):
        if not queries or len(candidates.keys() - negative_matches) >= limit:
            break
        pages = lookups.fetch(queries.values())
        exclusions.check_pages((pages[query], media_type) for media_type, query in queries.items())
        next_queries: dict[str, TMDBQuery] = {}
        for media_type, query in queries.items():
            page = pages[query]
            if page is None or response_rows(page) is None:
                incomplete = True
                continue
            add_page(media_type, query, page)
            next_query = next_discover_page(query, page)
            if next_query is not None:
                next_queries[media_type] = next_query
        queries = next_queries
    return incomplete


def seed_audience_ratings(seeds: Iterable[TitleSeed], metadata: dict[TitleKey, dict]) -> dict[TitleKey, int | None]:
    return {seed.key: audience(seed.key[0], seed.genre_ids, metadata.get(seed.key, {})) for seed in seeds}


def candidate_title_evidence(candidate: Candidate, matches: list[TitleMatch], seed_ratings: dict[TitleKey, int | None],
                             audience_metadata: dict[TitleKey, dict]) -> TitleEvidence:
    candidate_rating = audience(candidate.key[0], candidate.genre_ids, audience_metadata.get(candidate.key, {}))
    return score_title_evidence(matches, seed_ratings, candidate_rating)


def candidate_lookup_order(candidate: Candidate, evidence: TitleEvidence | None,
                           negative_matches: set[TitleKey]) -> tuple[int, bool, float, TitleKey]:
    penalty = LOW_RATING_PENALTY if candidate.key in negative_matches else 0
    return candidate.ranking_key(evidence, penalty=penalty)


def ranked_provider_queries(candidates: dict[TitleKey, Candidate], discover_matches: set[TitleKey], seeds: list[TitleSeed],
                            audience_metadata: dict[TitleKey, dict], negative_matches: set[TitleKey],
                            ) -> tuple[dict[TitleKey, TMDBQuery], set[TitleKey]]:
    seed_ratings = seed_audience_ratings(seeds, audience_metadata)
    matches = {key: title_matches(candidate, seeds) for key, candidate in candidates.items()}
    title_evidence = {key: candidate_title_evidence(candidates[key], evidence, seed_ratings, audience_metadata)
                      for key, evidence in matches.items() if evidence}
    audience_mismatches = {key for key, evidence in title_evidence.items()
                           if not evidence.points and candidates[key].reason is None}
    ranked_keys = sorted(candidates.keys() - discover_matches, key=lambda key: (
        key in audience_mismatches, *candidate_lookup_order(candidates[key], title_evidence.get(key), negative_matches),
    ))
    queries: dict[TitleKey, TMDBQuery] = {}
    for key in ranked_keys:
        candidate = candidates[key]
        queries[key] = (details_with(key, "watch/providers", rating_endpoint(key[0]))
                        if matches[key] and CHILDREN_GENRE not in candidate.genre_ids else watch_providers_query(key))
    return queries, audience_mismatches


def filter_streaming_candidates(candidates: dict[TitleKey, Candidate], discover_matches: set[TitleKey],
                                provider_ids: set[int], seeds: list[TitleSeed], lookups: RecommendationLookups,
                                audience_metadata: dict[TitleKey, dict], negative_matches: set[TitleKey],
                                *, limit: int, reserve: int,
                                priority_sample: set[TitleKey], empty_catalog_results: bool = False,
                                ) -> tuple[set[TitleKey], dict[TitleKey, Candidate]]:
    queries, audience_mismatches = ranked_provider_queries(candidates, discover_matches, seeds, audience_metadata,
                                                           negative_matches)
    ranked_keys = list(queries)
    first_checks = set(islice((key for key in ranked_keys if key in priority_sample and key not in audience_mismatches),
                              STREAMING_SOURCE_SAMPLE))
    if first_checks:
        ranked_keys.sort(key=lambda key: key not in first_checks)

    reserve_time = FINAL_FALLBACK_TIME_FRACTION if reserve else 0
    availability: dict[TitleKey, bool | None] = {}

    def record_availability(keys: Iterable[TitleKey]) -> None:
        retries: dict[TitleKey, TMDBQuery] = {}
        for key in keys:
            query = queries[key]
            if query not in lookups.results:
                continue
            data = lookups.results[query]
            provider_data = data
            if query.params and data is not None:
                candidates[key].record_collection(data)
                provider_data = appended_results(data, "watch/providers", dict)
                rating = appended_results(data, rating_endpoint(key[0]), list)
                if rating is not None:
                    audience_metadata[key] = rating
            availability[key] = available_on_services(provider_data, provider_ids)
            if query.params and availability[key] is None and lookups.can_try_standalone(query):
                retries[key] = watch_providers_query(key)

        if retries:
            checked = lookups.fetch(retries.values(), reserve=reserve, reserve_time_fraction=reserve_time)
            for key, query in retries.items():
                availability[key] = available_on_services(checked[query], provider_ids)

    lookups.reuse_cached(queries.values())
    record_availability(ranked_keys)

    # Leave equally plausible alternatives for the diversity pass and check
    # higher-priority unknowns even when lower-priority titles are cached.
    target = limit + DIVERSITY_LOOKAHEAD
    preferred_discover = len(discover_matches - negative_matches - audience_mismatches)
    fallback_discover = len((discover_matches & audience_mismatches) - negative_matches)
    can_project_ranking = (
        not seeds and not negative_matches and all(candidate.collection_id is None for candidate in candidates.values())
    )

    def verification_batch(slots: int) -> list[TitleKey]:
        if can_project_ranking:
            # Scores are stable and the diversity pass can consider every eligible alternative.
            projected = order_candidates((candidate for key, candidate in candidates.items()
                                          if availability.get(key, True) is True), limit)
            return list(islice((candidate.key for candidate in projected
                                if candidate.key in queries and candidate.key not in availability), slots))

        possible_count = min(preferred_discover, limit)
        batch: list[TitleKey] = []
        for key in ranked_keys:
            # Known audience conflicts can fill open slots without expanding the diversity pool.
            target_for_key = limit - fallback_discover if key in audience_mismatches else target
            if possible_count >= target_for_key:
                break
            if key not in availability:
                batch.append(key)
            if key not in negative_matches and (key not in availability or availability[key] is True):
                possible_count += 1
            if len(batch) >= slots:
                break
        return batch

    while slots := lookups.available_upstream(reserve):
        batch = verification_batch(slots)
        if not batch:
            break

        before = len(lookups.results)
        lookups.fetch((queries[key] for key in batch), reserve=reserve, reserve_time_fraction=reserve_time)
        if len(lookups.results) == before:
            break
        record_availability(batch)

    if empty_catalog_results and reserve == MIN_REFILL_LOOKUPS and lookups.available_upstream(reserve - 1):
        # Keep a general search. Use the other call on a related title only
        # when every check so far gave an eligible, non-demoted result.
        deprioritized = negative_matches | audience_mismatches
        confirmed = sum(available is True and key not in deprioritized for key, available in availability.items())
        if confirmed == len(availability) and (limit + 1) // 2 <= confirmed < limit:
            extra = next((key for key in ranked_keys if key not in availability and key not in deprioritized), None)
            if extra is not None:
                reserve -= 1
                lookups.fetch([queries[extra]], reserve=reserve, reserve_time_fraction=reserve_time)
                record_availability([extra])

    unavailable: set[TitleKey] = set()
    unverified: dict[TitleKey, Candidate] = {}
    for key in ranked_keys:
        available = availability.get(key)
        if available is not True:
            candidate = candidates.pop(key)
            if available is None:
                unverified[key] = candidate
            else:
                unavailable.add(key)
    return unavailable, unverified


def score_title_matches(candidates: dict[TitleKey, Candidate], seeds: list[TitleSeed],
                        audience_metadata: dict[TitleKey, dict], negative_matches: set[TitleKey],
                        lookups: RecommendationLookups, *, limit: int) -> set[TitleKey]:
    seed_ratings = seed_audience_ratings(seeds, audience_metadata)
    matches_by_key = {key: title_matches(candidate, seeds) for key, candidate in candidates.items()}
    ranked = sorted((key for key, matches in matches_by_key.items() if matches), key=lambda key: candidate_lookup_order(
        candidates[key], candidate_title_evidence(candidates[key], matches_by_key[key], seed_ratings, audience_metadata),
        negative_matches,
    ))
    known_child_titles = {seed.key for seed in seeds if CHILDREN_GENRE in seed.genre_ids}
    known_child_titles.update(key for key in ranked if CHILDREN_GENRE in candidates[key].genre_ids)
    leading_pairs: list[TitleKey] = []
    remaining_ratings: list[TitleKey] = []
    prioritized_count = 0
    for key in ranked:
        # Inferred activity genres can use audience data we already have.
        checks = [match for match in matches_by_key[key]
                  if match.direct or match.seed.reason.kind == "favorite_title"]
        if not checks:
            continue
        candidate_rating = audience(key[0], candidates[key].genre_ids, audience_metadata.get(key, {}))
        by_strength = sorted(checks, key=lambda match: (
            -title_match_strength(match, seed_ratings[match.seed.key], candidate_rating),
            not match.direct,
        ))
        strongest, *other_seeds = (match.seed.key for match in by_strength)
        # Check each likely pick against its strongest seed before spending
        # the remaining budget on secondary matches and lower-ranked titles.
        if prioritized_count < limit:
            leading_pairs.extend((strongest, key))
            remaining_ratings.extend(other_seeds)
            prioritized_count += 1
        else:
            remaining_ratings.extend((strongest, key, *other_seeds))

    rating_queries = {title: rating_query(title) for title in dict.fromkeys([*leading_pairs, *remaining_ratings])
                      if title not in known_child_titles and title not in audience_metadata}

    rating_data = lookups.fetch(rating_queries.values())
    audience_metadata.update((key, rating_data[query] or {}) for key, query in rating_queries.items())
    seed_ratings = seed_audience_ratings(seeds, audience_metadata)
    audience_mismatches: set[TitleKey] = set()
    for key in ranked:
        candidate = candidates[key]
        candidate_rating = audience(key[0], candidate.genre_ids, audience_metadata.get(key, {}))
        candidate.add_title_matches(matches_by_key[key], seed_ratings, candidate_rating)
        # Each title match has positive weight unless its audience conflicts.
        if candidate.reason is None:
            audience_mismatches.add(key)
    return audience_mismatches


def related_genre_fallback(seeds: list[TitleSeed], lookups: RecommendationLookups,
                           excluded: set[TitleKey], negative_matches: set[TitleKey], limit: int,
                           *, reserve: int, exclusions: CandidateExclusions) -> dict[TitleKey, Candidate]:
    """Try genres from the leading title-only seeds before falling back to trending."""
    title_seeds = islice((seed for seed in seeds if not seed.genre_ids), MAX_GENRE_FALLBACK_SEEDS)
    detail_queries = {TMDBQuery(f"/{seed.key[0]}/{seed.key[1]}"): seed for seed in title_seeds}
    if not detail_queries:
        return {}

    details = lookups.fetch(detail_queries, reserve=reserve + 1,
                            reserve_time_fraction=PRIMARY_FALLBACK_TIME_FRACTION)
    genre_queries: dict[TMDBQuery, TitleSeed] = {}
    alternate_queries: list[tuple[TMDBQuery, TMDBQuery, TitleSeed]] = []
    for query, seed in detail_queries.items():
        genres = detail_genre_ids(details[query])
        if not genres:
            continue
        primary = discover_query(seed.key[0], genres[0], providers="")
        genre_queries.setdefault(primary, seed)
        alternate_queries.extend((primary, discover_query(seed.key[0], genre, providers=""), seed)
                                 for genre in genres[1:])

    candidates: dict[TitleKey, Candidate] = {}

    def add_pages(queries: dict[TMDBQuery, TitleSeed]) -> set[TMDBQuery]:
        pages = lookups.fetch(queries, reserve=reserve, reserve_time_fraction=PRIMARY_FALLBACK_TIME_FRACTION)
        exclusions.check_pages((pages[query], seed.key[0]) for query, seed in queries.items())
        productive: set[TMDBQuery] = set()
        for query, seed in queries.items():
            for key, item in title_items(pages[query], seed.key[0]):
                if key in excluded or key in exclusions.blocked or key in candidates:
                    continue
                add_candidate(candidates, key, item).add_signal(1, seed.reason, group=seed.key)
                if key not in negative_matches:
                    productive.add(query)
        return productive

    productive = add_pages(genre_queries)
    if len(candidates.keys() - negative_matches) < limit:
        # Give a seed with no usable picks first claim on the one alternate search.
        for _, query, seed in sorted(alternate_queries, key=lambda alternate: alternate[0] in productive):
            if query not in genre_queries and query not in lookups.results:
                add_pages({query: seed})
                break
    return candidates


def next_genre_candidates(initial_pages: dict[TMDBQuery, dict | None], lookups: RecommendationLookups,
                          excluded: set[TitleKey], manual: list[tuple[str, str, int]], seeds: list[TitleSeed],
                          *, reserve: int, exclusions: CandidateExclusions) -> dict[TitleKey, Candidate]:
    queries = (next_discover_page(query, page) for query, page in initial_pages.items())
    next_queries = islice((query for query in queries if query is not None), MAX_UNFILTERED_GENRE_REFILL_PAGES)
    pages = lookups.fetch(next_queries, reserve=reserve, reserve_time_fraction=PRIMARY_FALLBACK_TIME_FRACTION)
    exclusions.check_pages((page, query.path.rsplit("/", 1)[-1]) for query, page in pages.items())
    candidates: dict[TitleKey, Candidate] = {}
    for query, page in pages.items():
        media_type = query.path.rsplit("/", 1)[-1]
        genre_filter = dict(query.params).get("with_genres")
        for key, item in title_items(page, media_type):
            if key in excluded or key in exclusions.blocked:
                continue
            candidate = add_candidate(candidates, key, item)
            if isinstance(genre_filter, int):
                candidate.genre_ids.add(genre_filter)
    for candidate in candidates.values():
        score_genre_matches(candidate, manual)
        candidate.add_title_matches(title_matches(candidate, seeds), {}, None)
    return candidates


def unfiltered_refill(lookups: RecommendationLookups, seeds: list[TitleSeed], excluded: set[TitleKey],
                      negative_matches: set[TitleKey], limit: int, *, genre_reserve: int,
                      weak_primary: dict[TitleKey, Candidate], genre_pages: dict[TMDBQuery, dict | None],
                      manual: list[tuple[str, str, int]], exclusions: CandidateExclusions) -> list[Candidate] | None:
    seen = excluded.copy()
    ranked: list[Candidate] = []
    demoted: list[Candidate] = []

    def add_source(candidates: dict[TitleKey, Candidate]) -> None:
        seen.update(candidates)
        for key in negative_matches & candidates.keys():
            candidate = candidates.pop(key)
            candidate.score -= LOW_RATING_PENALTY
            demoted.append(candidate)
        ranked.extend(order_candidates(candidates.values(), limit - len(ranked), previous_picks=ranked))

    add_source(weak_primary)
    add_source(next_genre_candidates(genre_pages, lookups, seen, manual, seeds,
                                     reserve=genre_reserve, exclusions=exclusions))
    if len(ranked) >= limit:
        return ranked

    add_source(related_genre_fallback(seeds, lookups, seen, negative_matches, limit - len(ranked),
                                      reserve=genre_reserve, exclusions=exclusions))
    if len(ranked) >= limit:
        return ranked

    query = TMDBQuery("/trending/all/week")
    data = lookups.fetch([query], reserve_time_fraction=FINAL_FALLBACK_TIME_FRACTION)[query]
    exclusions.check_pages([(data, None)])

    trending: dict[TitleKey, Candidate] = {}
    for key, item in title_items(data):
        if key not in seen and key not in exclusions.blocked:
            add_candidate(trending, key, item)
    add_source(trending)
    if len(ranked) >= limit:
        return ranked

    # A second general page can recover when earlier pages contain watched or rated titles.
    general_queries = {media_type: discover_query(media_type, None, providers="") for media_type in ("movie", "tv")}
    general_available = False
    for _ in range(MAX_GENERAL_REFILL_ROUNDS):
        if not general_queries or len(ranked) >= limit:
            break
        pages = lookups.fetch(general_queries.values())
        exclusions.check_pages((pages[query], media_type) for media_type, query in general_queries.items())
        next_queries: dict[str, TMDBQuery] = {}
        extra: dict[TitleKey, Candidate] = {}
        for media_type, query in general_queries.items():
            page = pages[query]
            if response_rows(page) is None:
                continue
            general_available = True
            for key, item in title_items(page, media_type):
                if key not in seen and key not in exclusions.blocked:
                    add_candidate(extra, key, item)
            next_query = next_discover_page(query, page)
            if next_query is not None:
                next_queries[media_type] = next_query
        add_source(extra)
        general_queries = next_queries
    ranked.extend(order_candidates(demoted, limit - len(ranked)))
    if not ranked and response_rows(data) is None and not general_available:
        return None
    return ranked


def home_genre_choices(manual: list[tuple[str, str, int]],
                       inferred: Counter[TitleKey]) -> dict[TitleKey, tuple[str, bool]]:
    choices: dict[TitleKey, tuple[str, bool]] = {}
    for kind, defaults in HOME_GENRES.items():
        names = {genre_id: name for name, genre_id in reversed(GENRE_IDS[kind].items())}
        ranked = {genre_id: True for media_type, _, genre_id in manual if media_type == kind}
        for (media_type, genre_id), _ in inferred.most_common():
            if media_type == kind and genre_id in names:
                ranked.setdefault(genre_id, True)
        for name in defaults:
            ranked.setdefault(GENRE_IDS[kind][name], False)
        for genre_id, personal in islice(ranked.items(), HOME_ROWS_PER_TYPE):
            choices[kind, genre_id] = names[genre_id], personal
    return choices


def build_home_rows(lookups: RecommendationLookups, choices: dict[TitleKey, tuple[str, bool]], limit: int, *,
                    providers: str = "", exclusions: CandidateExclusions | None = None,
                    incomplete: bool = False, page: int = 1) -> dict:
    choices = choices.copy()
    min_votes = STREAMING_FALLBACK_MIN_VOTES if providers else DISCOVER_MIN_VOTES
    queries = {key: discover_query(*key, providers, min_votes=min_votes, page=page) for key in choices}
    pages = lookups.fetch(queries.values(), reserve_time_fraction=FINAL_FALLBACK_TIME_FRACTION)
    seen = set() if exclusions is None else exclusions.blocked.copy()
    rows: dict[TitleKey, list[dict]] = {key: [] for key in choices}

    # Give every genre a turn before allocating the next title to avoid
    # draining a later row when the same title appears in multiple genres.
    def fill(sources: dict[TitleKey, dict | None]) -> None:
        candidates = {key: list(title_items(page, key[0])) for key, page in sources.items()}
        if exclusions is not None:
            exclusions.check(key for items in candidates.values() for key, _ in items)
            seen.update(exclusions.blocked)
        remaining = {key: iter(items) for key, items in candidates.items()}
        for _ in range(limit):
            for key, items in remaining.items():
                if len(rows[key]) >= limit:
                    continue
                for title, item in items:
                    if title in seen:
                        continue
                    seen.add(title)
                    rows[key].append(summarize(item, title[0]))
                    break

    fill({key: pages[query] for key, query in queries.items()})
    # Try a different popular genre when a preferred genre has no matches.
    alternatives = {}
    for media_type, defaults in HOME_GENRES.items():
        empty = [key for key in rows if key[0] == media_type and not response_rows(pages[queries[key]])]
        alternates = ((name, GENRE_IDS[media_type][name]) for name in defaults
                      if (media_type, GENRE_IDS[media_type][name]) not in choices)
        for current, (name, genre_id) in zip(empty, alternates):
            alternate = (media_type, genre_id)
            alternatives[alternate] = discover_query(*alternate, providers, min_votes=min_votes)
            choices[alternate] = (name, False)
            rows[alternate] = []
            del rows[current]
    alternative_pages = lookups.fetch(alternatives.values())
    queries.update(alternatives)
    pages.update(alternative_pages)
    fill({key: alternative_pages[query] for key, query in alternatives.items()})

    refill = {key: next_query for key, items in rows.items() if len(items) < limit
              and (next_query := next_discover_page(queries[key], pages[queries[key]])) is not None}
    next_pages = lookups.fetch(refill.values())
    fill({key: next_pages[query] for key, query in refill.items()})

    result_rows = [{"media_type": key[0], "genre_id": key[1], "genre": choices[key][0],
                    "personal": choices[key][1], "items": items}
                   for key, items in rows.items() if items]
    incomplete |= any(response_rows(page) is None for page in (*pages.values(), *next_pages.values()))
    if not result_rows and incomplete:
        raise APIError(503, "recommendations_unavailable", "Picks are unavailable right now. Try again.")
    personal = sum(choices[key][1] for key, items in rows.items() if items)
    basis = "popular" if personal == 0 else "genres" if personal == len(result_rows) else "mixed"
    result = {"rows": result_rows, "basis": basis}
    if incomplete:
        result["availability_incomplete" if providers else "incomplete"] = True
    return result


@catalog_router.get("/home-picks")
def public_home_picks(page: int = Query(1, ge=1, le=8)) -> dict:
    return build_home_rows(RecommendationLookups(), home_genre_choices([], Counter()), HOME_ROW_SIZE, page=page)


def personalized_home_picks(settings: Settings, limit: int, streaming_only: bool, user: AuthenticatedUser,
                            preferences: PostgresPreferenceStore, library: PostgresLibraryStore,
                            lookups: RecommendationLookups, *, page: int = 1) -> dict:
    choices = preferences.get(user.id)
    providers = ""
    incomplete = False
    if streaming_only:
        provider_ids, incomplete = resolve_recommendation_services(choices["streaming_services"], lookups)
        if not provider_ids:
            if incomplete:
                raise APIError(503, "recommendations_unavailable", "Streaming availability is unavailable right now. Try again.")
            raise APIError(422, "no_streaming_services", "Choose streaming services in Account before filtering.")
        providers = "|".join(map(str, sorted(provider_ids)))

    library_titles = library.recommendation_titles(user.id)
    favorite_titles, _ = favorite_signals(user, settings)
    ratings = rating_signals(user, settings)
    exclusions = CandidateExclusions(library, user.id,
                                     excluded_titles(library_titles) | excluded_titles(favorite_titles) | excluded_titles(ratings))
    manual = genre_requests(choices["favorite_genres"])
    seeds, _ = select_title_seeds(favorite_titles, ratings, library_titles)
    manual_counts = Counter(media_type for media_type, _, _ in manual)
    needs_genres = {kind for kind in HOME_GENRES if manual_counts[kind] < HOME_ROWS_PER_TYPE}
    queries = {seed.key: TMDBQuery(f"/{seed.key[0]}/{seed.key[1]}") for seed in seeds
               if not seed.genre_ids and seed.key[0] in needs_genres}
    details = lookups.fetch(queries.values(), reserve=HOME_ROWS_PER_TYPE * len(HOME_GENRES),
                            reserve_time_fraction=0.75) if queries else {}
    seeds = [replace(seed, genre_ids=frozenset(detail_genre_ids(details[queries[seed.key]])))
             if seed.key in queries else seed for seed in seeds]
    inferred = title_genres(seeds)
    # A 6/10 is a small genre preference, never a close-match seed. The
    # recommendation engine internally uses the existing five-star scale.
    for row in ratings:
        genre = GENRE_IDS[row["media_type"]].get(row.get("genre"))
        if genre and 3 <= row["rating"] < 4:
            inferred.setdefault((row["media_type"], genre), 0.25)
    return build_home_rows(lookups, home_genre_choices(manual, inferred), limit, providers=providers,
                           exclusions=exclusions, incomplete=incomplete, page=page)


@router.get("/recommendations")
def read_recommendations(settings: Config, limit: int = Query(default=12, ge=1, le=20),
                         streaming_only: bool = False,
                         user: AuthenticatedUser = Depends(current_user),
                         preferences: PostgresPreferenceStore = Depends(preference_store),
                         library: PostgresLibraryStore = Depends(library_store),
                         view: Literal["home"] | None = None, page: int = Query(1, ge=1, le=8)) -> dict:
    started = monotonic()
    lookups = RecommendationLookups()
    result = None
    status = 500
    result_cache_hit = False
    try:
        cache_key = (streaming_only, limit, f"home:{page}" if view == "home" and page > 1 else view)
        viewer_cache = None
        if settings.database_url:
            viewer_cache, result = recommendation_cache.read(user.id, cache_key)
            if result is not None:
                result_cache_hit = True
                status = 200
                return result
        build = personalized_home_picks if view == "home" else build_recommendations
        options = {"page": page} if view == "home" and page > 1 else {}
        result = build(settings, limit, streaming_only, user, preferences, library, lookups, **options)
        if (viewer_cache is not None and not result.get("availability_incomplete")
                and not result.get("incomplete") and not lookups.movielens_unavailable
                and not lookups.errors and all(lookup is not None for lookup in lookups.results.values())):
            recommendation_cache.store(user.id, cache_key, viewer_cache, result)
        status = 200
        return result
    except APIError as error:
        status = error.status_code
        raise
    finally:
        lookups.log_summary(streaming_only=streaming_only, limit=limit, result=result, status=status,
                            started=started, result_cache_hit=result_cache_hit)


def build_recommendations(settings: Settings, limit: int, streaming_only: bool, user: AuthenticatedUser,
                          preferences: PostgresPreferenceStore, library: PostgresLibraryStore,
                          lookups: RecommendationLookups) -> dict:
    choices = preferences.get(user.id)
    if streaming_only and not choices["streaming_services"]:
        raise APIError(422, "no_streaming_services", "Choose streaming services in Account before filtering.")

    library_titles = library.recommendation_titles(user.id)
    try:
        favorite_titles, favorite_people = favorite_signals(user, settings)
        ratings = rating_signals(user, settings)
    except APIError as exc:
        if exc.status_code != 503:
            raise
        raise APIError(503, "recommendations_unavailable",
                       "Your favorites or ratings are unavailable right now. Try again.") from exc
    exclusions = CandidateExclusions(
        library, user.id, excluded_titles(library_titles) | excluded_titles(favorite_titles) | excluded_titles(ratings)
    )
    providers = ""
    provider_ids: set[int] = set()
    availability_incomplete = False
    if streaming_only:
        provider_ids, availability_incomplete = resolve_recommendation_services(choices["streaming_services"], lookups)
        if not provider_ids:
            if availability_incomplete:
                raise APIError(503, "recommendations_unavailable", "Streaming availability is unavailable right now. Try again.")
            raise APIError(422, "no_streaming_services", "Choose streaming services in Account before filtering.")
        providers = "|".join(map(str, sorted(provider_ids)))
    seeds, negative_seeds = select_title_seeds(favorite_titles, ratings, library_titles)
    inferred_genres = title_genres(seeds)
    favorite_people = favorite_people[:MAX_PEOPLE_LOOKUPS]

    candidates: dict[TitleKey, Candidate] = {}
    audience_metadata: dict[TitleKey, dict] = {}
    manual = genre_requests(choices["favorite_genres"])
    requests = preferred_discover_requests(manual, inferred_genres, streaming_only)

    title_queries = [details_with(seed.key, "recommendations", rating_endpoint(seed.key[0]))
                     if streaming_only else recommendations_query(seed.key) for seed in seeds]
    negative_queries = {recommendations_query(key): key[0] for key in negative_seeds}
    discover_queries = [discover_query(media_type, genre_filter, providers) for media_type, genre_filter in requests]
    person_queries = [TMDBQuery(f"/person/{person['id']}/combined_credits") for person in favorite_people]
    fallback_reserve = MIN_REFILL_LOOKUPS
    verification_reserve = STREAMING_VERIFICATION_RESERVE if providers and (title_queries or person_queries) else 0
    initial_people = person_queries[:1] if providers and title_queries else person_queries
    deferred_people = person_queries[len(initial_people):]
    primary_queries = [*discover_queries, *title_queries, *initial_people[:1], *negative_queries, *initial_people[1:]]
    if streaming_only:
        lookups.reuse_cached((query for seed, query in zip(seeds, title_queries) if seed.genre_ids), seed_sections=True)
    primary = lookups.fetch(primary_queries, reserve=fallback_reserve + verification_reserve,
                            reserve_time_fraction=PRIMARY_FALLBACK_TIME_FRACTION)
    seed_results: dict[TitleKey, dict | None] = {}
    missing_related: dict[TitleKey, TMDBQuery] = {}
    for index, (seed, query) in enumerate(zip(seeds, title_queries)):
        data = primary[query]
        if streaming_only and lookups.can_try_standalone(query):
            combined = data or {}
            if not seed.genre_ids:
                seed_genres = detail_genre_ids(combined)
                if seed_genres:
                    seeds[index] = replace(seed, genre_ids=frozenset(seed_genres))
            rating = appended_results(combined, rating_endpoint(seed.key[0]), list)
            if rating is not None:
                audience_metadata[seed.key] = rating
            data = appended_results(combined, "recommendations", list)
            if data is None:
                missing_related[seed.key] = recommendations_query(seed.key)
        seed_results[seed.key] = data
    if missing_related:
        related = lookups.fetch(missing_related.values(), reserve=fallback_reserve + verification_reserve,
                                reserve_time_fraction=PRIMARY_FALLBACK_TIME_FRACTION)
        seed_results.update((key, related[query]) for key, query in missing_related.items())

    exclusions.check_pages([
        *((data, key[0]) for key, data in seed_results.items()),
        *((primary[query], media_type) for query, media_type in negative_queries.items()),
        *((primary[query], request[0]) for query, request in zip(discover_queries, requests)),
    ])
    negative_matches = {key for query, media_type in negative_queries.items()
                        for key, _ in eligible_related_titles(primary[query] or {}, media_type, exclusions.blocked)}

    for index, seed in enumerate(seeds):
        for key, item in eligible_related_titles(seed_results[seed.key] or {}, seed.key[0], exclusions.blocked):
            add_candidate(candidates, key, item).related_seeds.add(index)

    experiment_matches = {}
    if settings.movielens_model_version:
        matches = movie_matches(settings, user.id, ratings)
        if matches is None:
            lookups.movielens_unavailable = True
        else:
            exclusions.check(("movie", match.tmdb_id) for match in matches)
            experiment_matches = {("movie", match.tmdb_id): match for match in matches
                                  if ("movie", match.tmdb_id) not in exclusions.blocked
                                  and ("movie", match.tmdb_id) not in negative_matches}

    available_titles: set[TitleKey] = set()
    availability_incomplete |= any(response_rows(primary[query]) is None for query in discover_queries)
    for (media_type, genre_filter), query in zip(requests, discover_queries):
        for key, item in title_items(primary[query] or {}, media_type):
            if key in exclusions.blocked:
                continue
            available_titles.add(key)
            candidate = add_candidate(candidates, key, item)
            if isinstance(genre_filter, int):
                candidate.genre_ids.add(genre_filter)

    # Leave room for the normal fallback and streaming-provider verification.
    if experiment_matches:
        reserve = fallback_reserve + verification_reserve + 2
        extra_budget = lookups.available_upstream(reserve)
        new_keys = [key for key in experiment_matches if key not in candidates][:min(4, extra_budget)]
        queries = {key: TMDBQuery(f"/movie/{key[1]}") for key in new_keys}
        details = lookups.fetch(queries.values(), reserve=reserve)
        for key, query in queries.items():
            item = details[query]
            if item and item.get("id") == key[1] and item.get("title") and item.get("adult") is not True:
                candidate = add_candidate(candidates, key, item)
                candidate.genre_ids.update(detail_genre_ids(item))
        for key in experiment_matches.keys() & candidates.keys():
            match = experiment_matches[key]
            candidates[key].add_signal(min(5, max(1, round(8 * match.score))),
                                       Reason(match.source_title, "high_rating"),
                                       group=("movie", match.source_tmdb_id))

    for candidate in candidates.values():
        score_genre_matches(candidate, manual)

    # Sample title candidates, using any matching genre and credits already known.
    enough_available_titles = len(available_titles - negative_matches) >= limit
    should_sample = deferred_people and not enough_available_titles and len(candidates) >= limit + DIVERSITY_LOOKAHEAD
    title_candidates = candidates.copy() if should_sample else {}
    people_requests = list(zip(favorite_people, person_queries))
    new_credit_titles = add_people_candidates(candidates, (
        (person, primary.get(query) or {}) for person, query in people_requests[:len(initial_people)]
    ), exclusions, manual)

    sample_people = False
    if deferred_people:
        prefer_verification = False
        if title_candidates:
            queries, audience_mismatches = ranked_provider_queries(title_candidates, available_titles, seeds,
                                                                   audience_metadata, negative_matches)
            checks = (query for key, query in queries.items() if key not in negative_matches and key not in audience_mismatches)
            sample = lookups.fetch(islice(checks, STREAMING_SOURCE_SAMPLE),
                                   reserve=fallback_reserve + verification_reserve,
                                   reserve_time_fraction=PRIMARY_FALLBACK_TIME_FRACTION)
            prefer_verification = any(available_on_services(
                appended_results(data, "watch/providers", dict) if query.params else data, provider_ids,
            ) is True for query, data in sample.items() if data is not None)
            sample_people = not prefer_verification
        if not prefer_verification:
            primary.update(lookups.fetch(deferred_people, reserve=fallback_reserve + verification_reserve,
                                         reserve_time_fraction=PRIMARY_FALLBACK_TIME_FRACTION))
        else:
            # A full pool of unchecked title matches makes availability the
            # next bottleneck. Use cached credits without giving up those checks.
            lookups.reuse_cached(deferred_people)
            primary.update((query, lookups.results.get(query)) for query in deferred_people)

        new_credit_titles.update(add_people_candidates(candidates, (
            (person, primary.get(query) or {}) for person, query in people_requests[len(initial_people):]
        ), exclusions, manual))

    # Try distinct credit matches early if the title sample found no subscriptions.
    priority_sample = new_credit_titles if sample_people else set()

    unavailable_titles: set[TitleKey] = set()
    unverified: dict[TitleKey, Candidate] = {}
    if providers:
        reserve = fallback_reserve if not enough_available_titles else 0
        unavailable_titles, unverified = filter_streaming_candidates(
            candidates, available_titles, provider_ids, seeds, lookups, audience_metadata, negative_matches,
            limit=limit, reserve=reserve, priority_sample=priority_sample,
            empty_catalog_results=all(response_rows(primary[query]) == [] for query in discover_queries),
        )

    weak_primary: dict[TitleKey, Candidate] = {}
    if not providers:
        weak_matches = {key for key in negative_matches & candidates.keys()
                        if candidates[key].score < LOW_RATING_PENALTY and not title_matches(candidates[key], seeds)}
        if len(candidates) - len(weak_matches) < limit:
            weak_primary = {key: candidates.pop(key) for key in weak_matches}

    has_primary_picks = bool(candidates)
    # Demoted titles stay eligible, but they should not end the search for alternatives.
    if providers and len(candidates.keys() - negative_matches) < limit:
        initial_pages = {media_type: (query, primary[query])
                         for (media_type, _), query in zip(requests, discover_queries)}
        availability_incomplete |= refill_streaming_candidates(
            candidates, unavailable_titles, manual, providers, initial_pages, unverified,
            negative_matches, lookups, limit, seeds=seeds, exclusions=exclusions,
        )
        remaining_slots = limit - len(candidates.keys() - negative_matches)
        if remaining_slots > 0 and unverified and lookups.available_upstream(0):
            # Reuse the general refill reserve when catalog pages came from cache.
            remaining_candidates = unverified
            _, unverified = filter_streaming_candidates(
                remaining_candidates, set(), provider_ids, seeds, lookups, audience_metadata, negative_matches,
                limit=remaining_slots, reserve=0, priority_sample=set(),
            )
            candidates.update(remaining_candidates)

    refill: list[Candidate] | None = None
    if not providers and len(candidates) < limit:
        genre_reserve = MIN_REFILL_LOOKUPS + (AUDIENCE_PAIR_LOOKUPS if has_primary_picks else 0)
        refill = unfiltered_refill(lookups, seeds, set(candidates), negative_matches,
                                  limit - len(candidates), genre_reserve=genre_reserve, weak_primary=weak_primary,
                                  genre_pages={query: primary[query] for query in discover_queries}, manual=manual,
                                  exclusions=exclusions)
        if not has_primary_picks and refill is None:
            raise APIError(503, "recommendations_unavailable", "Recommendations are unavailable right now. Try again.")

    audience_mismatches: set[TitleKey] = set()
    if seeds and (providers or has_primary_picks):
        audience_mismatches = score_title_matches(candidates, seeds, audience_metadata, negative_matches, lookups,
                                                  limit=limit)

    if not candidates and providers:
        if availability_incomplete or unverified:
            raise APIError(503, "recommendations_unavailable",
                           "Streaming availability is unavailable right now. Try again.")

    for key in negative_matches & candidates.keys():
        candidates[key].score -= LOW_RATING_PENALTY

    deferred_picks: list[Candidate] = []
    if providers:
        for key in audience_mismatches:
            candidates[key].score -= 1
    else:
        # A potential title match can become too weak once audience evidence is scored.
        deferred_keys = audience_mismatches | {key for key in negative_matches & candidates.keys()
                                              if candidates[key].score < 0}
        deferred_picks = [candidates.pop(key) for key in deferred_keys]
        missing_slots = limit - len(candidates) - len(refill or ())
        if deferred_keys and missing_slots > 0:
            refill = refill or []
            seen = candidates.keys() | deferred_keys | {candidate.key for candidate in refill}
            alternatives = unfiltered_refill(lookups, [], seen, negative_matches, missing_slots,
                                             genre_reserve=0, weak_primary={}, genre_pages={}, manual=[],
                                             exclusions=exclusions)
            refill.extend(alternatives or [])

    ranked = order_candidates(candidates.values(), limit)
    ranked.extend(refill or [])
    ranked.extend(order_candidates(deferred_picks, limit - len(ranked)))
    reasons = {candidate.reason.kind for candidate in ranked if candidate.reason is not None}
    if reasons - {"genre"}:
        basis = "favorites"
    elif reasons:
        basis = "genres"
    else:
        basis = "popular"

    items = []
    for candidate in ranked:
        summary = summarize(candidate.item, candidate.key[0])
        reason = candidate.reason
        if providers:
            standalone = watch_providers_query(candidate.key)
            combined = details_with(candidate.key, "watch/providers", rating_endpoint(candidate.key[0]))
            payload = lookups.results.get(standalone)
            if payload is None and (detail := lookups.results.get(combined)) is not None:
                payload = appended_results(detail, "watch/providers", dict)
            names = subscription_names(payload, provider_ids)
            if names:
                summary["subscription_providers"] = names
        items.append({**summary, "reason": reason.label if reason else None, "reason_type": reason.kind if reason else None})
    result = {"items": items, "basis": basis}
    if providers and 0 < len(items) < limit and (availability_incomplete or unverified):
        result["availability_incomplete"] = True
    return result
