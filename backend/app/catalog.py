"""Public movie and TV discovery backed by TMDB."""

import logging
import os
import re
import time
from collections import OrderedDict
from collections.abc import Callable, Iterable
from concurrent.futures import Future, ThreadPoolExecutor, TimeoutError as FutureTimeoutError, wait
from dataclasses import dataclass
from datetime import date
from threading import Lock
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, Query

from app.accounts import current_user, preference_store
from app.auth import AuthenticatedUser
from app.errors import APIError
from app.preferences import STREAMING_SERVICES, PreferenceStore
from app.tmdb_resilience import get_catalog_executor

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/catalog", tags=["catalog"])
filtered_router = APIRouter(prefix="/api/me/catalog", tags=["catalog"])

SERVICE_IDS = {"Netflix": {8}, "Hulu": {15}, "Disney+": {337}, "Apple TV+": {350}, "Max": {384, 1899}}
SERVICE_NAMES = {"Netflix": {"netflix"}, "Hulu": {"hulu"}, "Disney+": {"disney plus", "disney+"},
                 "Apple TV+": {"apple tv plus", "apple tv", "apple tv+"}, "Max": {"max", "hbo max"},
                 "Amazon Prime Video": {"amazon prime video", "amazon prime video with ads", "prime video"},
                 "Peacock Premium": {"peacock", "peacock premium", "peacock premium plus"}}
_SERVICE_NAMES_BY_KEY = {name.casefold(): name for name in SERVICE_IDS}
_SERVICE_NAMES_BY_KEY.update((alias, name) for name, aliases in SERVICE_NAMES.items() for alias in aliases)
TMDB_BASE = "https://api.themoviedb.org/3"
MediaType = Literal["movie", "tv"]
TMDBEvent = Literal["cache", "upstream", "timeout", "rate_limited", "shared", "shared_timeout"]

_TMDB_HTTP_TIMEOUT_SECONDS = 10.0
_TMDB_CACHE_TTL_SECONDS = 600.0
_TMDB_CACHE_MAX_ENTRIES = 512
_tmdb_cache: OrderedDict[tuple, tuple[float, dict]] = OrderedDict()
_tmdb_cache_lock = Lock()
_tmdb_client_lock = Lock()
_tmdb_client: httpx.Client | None = None


@dataclass(frozen=True)
class PendingTMDBLookup:
    deadline: float
    future: Future[dict]


_tmdb_pending: dict[tuple, PendingTMDBLookup] = {}


def _get_client() -> httpx.Client:
    global _tmdb_client
    with _tmdb_client_lock:
        if _tmdb_client is None or _tmdb_client.is_closed:
            _tmdb_client = httpx.Client(
                base_url=TMDB_BASE,
                timeout=_TMDB_HTTP_TIMEOUT_SECONDS,
                headers={"Accept": "application/json"},
            )
        return _tmdb_client


def close_tmdb_client() -> None:
    global _tmdb_client
    with _tmdb_client_lock:
        if _tmdb_client is not None and not _tmdb_client.is_closed:
            _tmdb_client.close()
        _tmdb_client = None


def clear_tmdb_cache() -> None:
    with _tmdb_cache_lock:
        _tmdb_cache.clear()


def _cache_key(path: str, params: dict | None) -> tuple:
    items = tuple(sorted((str(k), str(v)) for k, v in (params or {}).items()))
    return (path, items)


def _cached_tmdb_response_locked(key: tuple) -> dict | None:
    cached = _tmdb_cache.get(key)
    if cached is not None:
        expires_at, payload = cached
        if expires_at > time.monotonic():
            _tmdb_cache.move_to_end(key)
            return payload
        _tmdb_cache.pop(key, None)
    return None


def cached_tmdb_response(path: str, params: dict | None = None) -> dict | None:
    """Return fresh public catalog data without making an upstream request."""
    if not os.environ.get("TMDB_READ_ACCESS_TOKEN", "").strip():
        return None
    key = _cache_key(path, params)
    with _tmdb_cache_lock:
        return _cached_tmdb_response_locked(key)


def _shareable_watch_providers(payload: object) -> bool:
    if not isinstance(payload, dict) or not isinstance(payload.get("results"), dict):
        return False
    region = payload["results"].get("US", {})
    if not isinstance(region, dict):
        return False
    for category in ("flatrate", "rent", "buy"):
        offers = region.get(category, [])
        if not isinstance(offers, list) or any(not isinstance(offer, dict) for offer in offers):
            return False
    return all(type(offer.get("provider_id")) is int and offer["provider_id"] > 0
               for offer in region.get("flatrate", []))


def _shareable_audience_ratings(payload: object, resource: str) -> bool:
    if not isinstance(payload, dict) or not isinstance(payload.get("results"), list):
        return False
    for region in payload["results"]:
        if not isinstance(region, dict) or not isinstance(region.get("iso_3166_1"), str):
            return False
        if resource == "content_ratings":
            if not isinstance(region.get("rating"), str):
                return False
        else:
            releases = region.get("release_dates")
            if not isinstance(releases, list) or any(
                not isinstance(release, dict) or not isinstance(release.get("certification"), str)
                for release in releases
            ):
                return False
    return True


def _shareable_related_titles(payload: object) -> bool:
    if not isinstance(payload, dict):
        return False
    page = payload.get("page", 1)
    rows = payload.get("results")
    return type(page) is int and page == 1 and isinstance(rows, list) and all(isinstance(row, dict) for row in rows)


def cached_title_seed_sections(path: str, rating_resource: str) -> dict | None:
    """Reuse both seed sections when the caller already knows the title's genres."""
    related = cached_tmdb_response(f"{path}/recommendations")
    if not _shareable_related_titles(related):
        return None
    ratings = cached_tmdb_response(f"{path}/{rating_resource}")
    if not _shareable_audience_ratings(ratings, rating_resource):
        return None
    return {"recommendations": related, rating_resource: ratings}


def _shareable_title_appends(path: str, params: dict, data: dict) -> Iterable[tuple[str, dict]]:
    append = params.get("append_to_response")
    if (len(params) != 1 or not isinstance(append, str) or not path.startswith(("/movie/", "/tv/"))
            or path.count("/") != 2 or not path.rsplit("/", 1)[-1].isdigit()):
        return

    requested = set(append.split(","))
    providers = data.get("watch/providers")
    if "watch/providers" in requested and _shareable_watch_providers(providers):
        yield "watch/providers", providers

    resource = "content_ratings" if path.startswith("/tv/") else "release_dates"
    ratings = data.get(resource)
    if resource in requested and _shareable_audience_ratings(ratings, resource):
        yield resource, ratings

    related = data.get("recommendations")
    if "recommendations" in requested and _shareable_related_titles(related):
        yield "recommendations", related


def tmdb_get(path: str, params: dict | None = None, *, timeout: float | None = None,
             on_event: Callable[[TMDBEvent], None] | None = None) -> dict:
    token = os.environ.get("TMDB_READ_ACCESS_TOKEN", "").strip()
    if not token:
        raise APIError(503, "catalog_unavailable", "Movie and TV discovery is not configured.")

    key = _cache_key(path, params)
    deadline = time.monotonic() + (timeout if timeout is not None else _TMDB_HTTP_TIMEOUT_SECONDS)
    can_retry_shared_timeout = True
    while True:
        with _tmdb_cache_lock:
            cached = _cached_tmdb_response_locked(key)
            pending = _tmdb_pending.get(key)
            if cached is None and pending is None:
                pending = PendingTMDBLookup(deadline, Future())
                _tmdb_pending[key] = pending
                break
        if cached is not None:
            if on_event is not None:
                on_event("cache")
            return cached

        if on_event is not None:
            on_event("shared")
        try:
            return pending.future.result(timeout=max(0.0, deadline - time.monotonic()))
        except FutureTimeoutError as exc:
            if on_event is not None:
                on_event("shared_timeout")
            raise APIError(503, "catalog_unavailable", "Movie and TV data is unavailable. Please try again.") from exc
        except APIError as exc:
            if (can_retry_shared_timeout and isinstance(exc.__cause__, httpx.TimeoutException)
                    and pending.deadline < deadline and time.monotonic() < deadline):
                can_retry_shared_timeout = False
                continue
            raise APIError(exc.status_code, exc.error, exc.message) from exc

    try:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise APIError(503, "catalog_unavailable", "Movie and TV data is unavailable. Please try again.")
        data = _request_tmdb(path, params, token, remaining, on_event)
    except BaseException as exc:
        with _tmdb_cache_lock:
            _tmdb_pending.pop(key)
        pending.future.set_exception(exc)
        raise

    appended = list(_shareable_title_appends(path, params or {}, data))
    with _tmdb_cache_lock:
        expires_at = time.monotonic() + _TMDB_CACHE_TTL_SECONDS
        for resource, payload in appended:
            resource_key = _cache_key(f"{path}/{resource}", None)
            _tmdb_cache[resource_key] = (expires_at, payload)
            _tmdb_cache.move_to_end(resource_key)
        _tmdb_cache[key] = (expires_at, data)
        _tmdb_cache.move_to_end(key)
        while len(_tmdb_cache) > _TMDB_CACHE_MAX_ENTRIES:
            _tmdb_cache.popitem(last=False)
        _tmdb_pending.pop(key)
    pending.future.set_result(data)
    return data


def _request_tmdb(path: str, params: dict | None, token: str, timeout: float,
                  on_event: Callable[[TMDBEvent], None] | None) -> dict:
    try:
        client = _get_client()
        if on_event is not None:
            on_event("upstream")
        response = client.get(
            path,
            params=params,
            headers={"Authorization": f"Bearer {token}"},
            timeout=timeout,
        )
        response.raise_for_status()
        data = response.json()
    except httpx.HTTPStatusError as exc:
        status_code = exc.response.status_code
        if status_code == 404:
            raise APIError(404, "title_not_found", "This title could not be found.") from exc
        if status_code == 429:
            if on_event is not None:
                on_event("rate_limited")
            logger.warning("TMDB rate limit hit on %s", path)
            raise APIError(503, "catalog_rate_limited", "Movie and TV data is busy. Please try again later.") from exc
        logger.warning("TMDB upstream HTTP %s on %s", status_code, path)
        raise APIError(502, "catalog_upstream_error", "Movie and TV data is unavailable. Please try again.") from exc
    except (httpx.HTTPError, ValueError) as exc:
        if on_event is not None and isinstance(exc, httpx.TimeoutException):
            on_event("timeout")
        logger.exception("TMDB request failed for %s", path)
        raise APIError(503, "catalog_unavailable", "Movie and TV data is unavailable. Please try again.") from exc

    result_type: type | None = None
    if path == "/movie/now_playing" or path.startswith(("/discover/", "/trending/", "/watch/providers/")) or path.endswith("/recommendations"):
        result_type = list
    elif path.endswith("/watch/providers"):
        result_type = dict
    if not isinstance(data, dict) or (result_type is not None and not isinstance(data.get("results"), result_type)):
        raise APIError(502, "catalog_upstream_error", "Movie and TV data could not be read.")

    return data


def summarize(item: dict, media_type: str) -> dict:
    summary = {
        "id": item.get("id"),
        "media_type": media_type,
        "name": item.get("title") if media_type == "movie" else item.get("name"),
        "release_date": item.get("release_date") if media_type == "movie" else item.get("first_air_date"),
        "overview": item.get("overview") or "",
        "poster_path": item.get("poster_path"),
    }
    # Lists already contain this data. Reuse it for cards and filter controls
    # without fetching full details once for every poster.
    if isinstance(item.get("backdrop_path"), str):
        summary["backdrop_path"] = item["backdrop_path"]
    if isinstance(item.get("genre_ids"), list):
        summary["genre_ids"] = [value for value in item["genre_ids"] if type(value) is int]
    rating, votes = item.get("vote_average"), item.get("vote_count")
    if type(votes) is int and votes > 0 and type(rating) in (float, int) and 0 <= rating <= 10:
        summary.update(tmdb_vote_average=rating, vote_count=votes)
    if type(item.get("popularity")) in (int, float) and item["popularity"] >= 0:
        summary["popularity"] = item["popularity"]
    return summary


def service_name_key(name: str) -> str:
    normalized = " ".join(name.split()).casefold()
    return _SERVICE_NAMES_BY_KEY.get(normalized, normalized)


def merge_streaming_providers(pages: Iterable[dict]) -> list[dict]:
    """Merge the US movie and TV provider lists using each service's best TMDB rank."""
    legacy_names = {provider_id: name for name, ids in SERVICE_IDS.items() for provider_id in ids}
    providers: dict[str, dict] = {}
    for data in pages:
        for item in data.get("results") or []:
            if not isinstance(item, dict):
                continue
            provider_id = item.get("provider_id")
            if type(provider_id) is not int or provider_id <= 0:
                continue
            name = legacy_names.get(provider_id) or item.get("provider_name")
            if not isinstance(name, str) or not name.strip():
                continue
            name = " ".join(name.split())
            key = service_name_key(name)
            display_priorities = item.get("display_priorities")
            rank = item.get("display_priority")
            if isinstance(display_priorities, dict):
                rank = display_priorities.get("US", rank)
            rank = rank if isinstance(rank, int) and rank >= 0 else float("inf")
            display_name = _SERVICE_NAMES_BY_KEY.get(name.casefold(), name)
            provider = providers.setdefault(key, {"name": display_name, "ids": set(), "rank": rank})
            provider["ids"].add(provider_id)
            provider["rank"] = min(provider["rank"], rank)
    return sorted(providers.values(), key=lambda item: (item["rank"], item["name"].casefold()))


def streaming_providers() -> list[dict]:
    return merge_streaming_providers(tmdb_get(f"/watch/providers/{kind}", {"watch_region": "US"}) for kind in ("movie", "tv"))


def needs_provider_catalog(selected: list[str]) -> bool:
    return any(service_name_key(name) not in SERVICE_IDS for name in selected)


def streaming_provider_ids(selected: list[str], *, catalog: list[dict] | None = None) -> set[int]:
    names = {service_name_key(name) for name in selected}
    ids = {provider_id for name in names for provider_id in SERVICE_IDS.get(name, ())}
    unmapped = names - SERVICE_IDS.keys()
    if unmapped:
        providers = streaming_providers() if catalog is None else catalog
        ids.update(provider_id for item in providers if service_name_key(item["name"]) in unmapped
                   for provider_id in item["ids"])
    return ids


_WATCH_PAGE_ONLY = frozenset({
    "amazon prime video free with ads", "amazon video", "apple tv store", "google play movies",
    "fandango", "fandango at home", "fandango at home free", "justwatch tv free", "justwatch tv store",
    "netflix kids", "youtube", "youtube free", "youtube premium", "adult swim",
})

# Include common brand spellings when the directory uses a different name.
_SERVICE_SEARCH_NAMES = {
    "Apple TV+": "apple tv plus", "Max": "hbo max", "Disney+": "disney plus",
    "AMC+": "amc plus", "Discovery +": "discovery plus", "Starz": "stars", "ViX": "vix",
    "MGM Plus": "mgm+", "Amazon Prime Video": "prime video ultra",
}


def _search_key(value: str) -> str:
    return re.sub(r"[^\w]+", "", value.casefold().replace("+", " plus "))


def _selectable_service_names() -> set[str]:
    names = set(STREAMING_SERVICES)
    names.update(provider["name"] for provider in streaming_providers() if provider["name"].casefold() not in _WATCH_PAGE_ONLY)
    return names


@router.get("/streaming-services")
def list_streaming_services(view: Literal["directory"] | None = None) -> dict:
    if view == "directory":
        return {"items": sorted(_selectable_service_names(), key=str.casefold)}
    return {"items": [provider["name"] for provider in streaming_providers()]}


@router.get("/streaming-services/popular")
def popular_streaming_services() -> dict:
    return {"items": list(STREAMING_SERVICES)}


@router.get("/streaming-services/search")
def search_streaming_services(q: str = Query(max_length=100)) -> dict:
    query = _search_key(q)
    if not query:
        return {"items": []}
    matches = []
    for name in _selectable_service_names():
        keys = (_search_key(name), _search_key(_SERVICE_SEARCH_NAMES.get(name, "")))
        if any(query in key for key in keys):
            rank = 0 if query in keys else 1 if any(key.startswith(query) for key in keys) else 2
            matches.append((rank, name))
    matches.sort(key=lambda match: (match[0], match[1].casefold()))
    return {"items": [name for _, name in matches[:12]]}


@router.get("/trending")
def trending() -> dict:
    data = tmdb_get("/trending/all/week")
    titles = [
        {**summarize(item, item["media_type"]), "backdrop_path": item.get("backdrop_path")}
        for item in data.get("results", [])
        if isinstance(item, dict)
        and item.get("media_type") in ("movie", "tv")
        and item.get("id") is not None
        and not item.get("adult")
    ]
    return {"items": titles[:6]}


@router.get("/search")
def search(query: str = Query(min_length=1, max_length=200),
           page: int = Query(default=1, ge=1, le=500),
           media_type: Literal["movie", "tv"] | None = None) -> dict:
    query = query.strip()
    if not query:
        raise APIError(422, "invalid_query", "Enter a title to search.")
    data = tmdb_get(f"/search/{media_type or 'multi'}", {"query": query, "page": page, "include_adult": "false"})
    return {
        "items": [summarize(item, media_type or item["media_type"]) for item in data.get("results", [])
                  if isinstance(item, dict) and not item.get("adult")
                  and (media_type or item.get("media_type") in ("movie", "tv"))],
        "page": data.get("page", page),
        "total_pages": data.get("total_pages", 0),
    }


@filtered_router.get("/search")
def search_available(query: str = Query(min_length=1, max_length=200), page: int = Query(default=1, ge=1, le=500),
                     user: AuthenticatedUser = Depends(current_user),
                     preferences: PreferenceStore = Depends(preference_store),
                     media_type: Literal["movie", "tv"] | None = None) -> dict:
    selected = preferences.get(user.id)["streaming_services"]
    if not selected:
        raise APIError(422, "no_streaming_services", "Choose streaming services in Account before filtering.")
    selected_ids = streaming_provider_ids(selected)
    selected_names = {name.casefold() for name in selected}
    selected_names.update(alias for service in selected for alias in SERVICE_NAMES.get(service, ()))
    data = search(query, page, media_type)

    def matching_providers(item: dict) -> tuple[bool, list[str]]:
        providers = tmdb_get(f"/{item['media_type']}/{item['id']}/watch/providers")
        region = providers.get("results", {}).get("US", {})
        matched = False
        names: dict[str, str] = {}
        for provider in region.get("flatrate", []):
            if not isinstance(provider, dict):
                continue
            provider_id = provider.get("provider_id")
            name = str(provider.get("provider_name") or "").strip()
            if provider_id in selected_ids or name.casefold() in selected_names:
                matched = True
                if name:
                    names.setdefault(name.casefold(), name)
        return matched, list(names.values())

    items = data["items"]
    # TMDB multi-search pages contain at most 20 results; limit concurrent lookups.
    with ThreadPoolExecutor(max_workers=5) as pool:
        matches = list(pool.map(matching_providers, items))
    return {**data, "items": [{**item, "subscription_providers": names}
                              for item, (matched, names) in zip(items, matches) if matched],
            "availability_region": "US", "filtered_by_services": True}


@router.get("/people/search")
def search_people(query: str = Query(min_length=1, max_length=200),
                  page: int = Query(default=1, ge=1, le=500),
                  role: Literal["acting", "director"] | None = None) -> dict:
    query = query.strip()
    if not query:
        raise APIError(422, "invalid_query", "Enter a name to search.")
    data = tmdb_get("/search/person", {"query": query, "page": page, "include_adult": "false"})
    fields = ("id", "name", "profile_path", "known_for_department")
    people = [p for p in optional_object_rows(data.get("results"))
              if type(p.get("id")) is int and p["id"] > 0 and not p.get("adult")
              and isinstance(p.get("name"), str) and p["name"].strip()]
    department = "Acting" if role == "acting" else "Directing"
    verified = set()
    incomplete = False
    if role:
        # Check exact-name matches with a different primary role concurrently.
        # Partial input must not fan out into a credit request per result.
        exact = _search_key(query)
        candidates = list(dict.fromkeys(p["id"] for p in people if p.get("known_for_department") != department
                                        and _search_key(p["name"]) == exact))[:3]
        if candidates:
            pool = get_catalog_executor()
            checks = {pool.submit(person_credits, person_id, role): person_id for person_id in candidates}
            done, pending = wait(checks, timeout=2)
            for task in pending:
                task.cancel()
                incomplete = True
            for task in done:
                try:
                    if task.result()["items"]:
                        verified.add(checks[task])
                except APIError:
                    incomplete = True
    items = []
    for person in people:
        if role and person.get("known_for_department") != department and person["id"] not in verified:
            continue
        titles = [title.get("title") or title.get("name") for title in person.get("known_for") or []
                  if isinstance(title, dict) and not title.get("adult")]
        items.append({**{field: person.get(field) for field in fields},
                      "known_for": list(dict.fromkeys(title for title in titles if isinstance(title, str) and title))[:2]})
    return {"items": items, "page": data.get("page", page), "total_pages": data.get("total_pages", 0),
            **({"incomplete": True} if incomplete else {})}


@router.get("/people/{person_id}")
def person_details(person_id: int) -> dict:
    if not 0 < person_id <= 2147483647:
        raise APIError(422, "invalid_person", "Invalid TMDB person ID.")
    data = tmdb_get(f"/person/{person_id}")
    if data.get("id") != person_id or not data.get("name") or data.get("adult"):
        raise APIError(404, "person_not_found", "This person could not be found.")
    return {field: data.get(field) for field in
            ("id", "name", "profile_path", "biography", "birthday", "deathday", "place_of_birth")}


@router.get("/people/{person_id}/credits")
def person_credits(person_id: int, role: Literal["acting", "creator", "director"] = "acting") -> dict:
    if person_id <= 0:
        raise APIError(422, "invalid_person", "Person IDs must be positive.")
    data = tmdb_get(f"/person/{person_id}/combined_credits")
    titles = {}
    credits = optional_object_rows(data.get("cast" if role == "acting" else "crew"))
    crew_jobs = {"creator": {"Creator", "Created By"}, "director": {"Director"}}
    for credit in credits:
        media_type = credit.get("media_type")
        if media_type not in ("movie", "tv") or credit.get("id") is None or credit.get("adult"):
            continue
        if role != "acting" and credit.get("job") not in crew_jobs[role]:
            continue
        title = summarize(credit, media_type)
        if not title["name"]:
            continue
        key = (media_type, title["id"])
        entry = titles.setdefault(key, {**title, "characters": [], "popularity": credit.get("popularity") or 0})
        character = credit.get("character") if role == "acting" else None
        if character and character not in entry["characters"]:
            entry["characters"].append(character)
    return {"items": sorted(titles.values(), key=lambda title: title["release_date"] or "", reverse=True)}


def optional_object_rows(value: object) -> list[dict]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def credited_people(people: list[dict]) -> list[dict]:
    credits = {}
    for person in people:
        if person.get("id") is not None and person.get("name"):
            credits.setdefault(person["id"], {
                "id": person["id"], "name": person["name"], "profile_path": person.get("profile_path"),
            })
    return list(credits.values())


def directors(crew: list[dict]) -> list[dict]:
    return credited_people([person for person in crew if person.get("job") == "Director"])


DEFAULT_REGION = "US"
WATCH_CATEGORIES = ("flatrate", "rent", "buy")


def _title_with_providers(media_type: str, tmdb_id: int, *, allow_missing_availability: bool = False) -> tuple[dict, str, dict]:
    if tmdb_id <= 0:
        raise APIError(422, "invalid_title", "Title IDs must be positive.")
    credits_key = "aggregate_credits" if media_type == "tv" else "credits"
    append = f"watch/providers,{credits_key}"
    if media_type == "movie":
        append += ",release_dates"
    data = tmdb_get(f"/{media_type}/{tmdb_id}", {"append_to_response": append})
    providers = data.get("watch/providers")
    if not isinstance(providers, dict):
        try:
            providers = tmdb_get(f"/{media_type}/{tmdb_id}/watch/providers")
        except APIError:
            if not allow_missing_availability:
                raise
            providers = {}
    return data, credits_key, providers if isinstance(providers, dict) else {}


def availability_for(providers: dict, region: str) -> dict:
    """Watch options for one country, plus every country TMDB reports options for."""
    results = providers.get("results")
    if not isinstance(results, dict):
        results = {}
    offers = results.get(region)
    if not isinstance(offers, dict):
        offers = {}

    def names(category: str) -> list[str]:
        rows = offers.get(category)
        return [row["provider_name"].strip() for row in rows if isinstance(row, dict) and isinstance(row.get("provider_name"), str)
                and row["provider_name"].strip()] if isinstance(rows, list) else []

    link = offers.get("link")
    return {
        "region": region,
        "link": link if isinstance(link, str) and link.startswith("https://") else None,
        **{category: names(category) for category in WATCH_CATEGORIES},
        "available_regions": sorted(code for code, value in results.items()
                                    if isinstance(code, str) and len(code) == 2 and code.isascii()
                                    and code.isupper() and isinstance(value, dict)),
    }


def _theatrical_release_dates(data: dict) -> dict[str, list[date]]:
    dates_by_region: dict[str, list[date]] = {}
    releases = data.get("release_dates")
    if not isinstance(releases, dict):
        return dates_by_region
    for country in optional_object_rows(releases.get("results")):
        code = country.get("iso_3166_1")
        if not isinstance(code, str) or not re.fullmatch("[A-Z]{2}", code):
            continue
        for release in optional_object_rows(country.get("release_dates")):
            timestamp = release.get("release_date")
            if release.get("type") not in (2, 3) or not isinstance(timestamp, str):
                continue
            try:
                day = date.fromisoformat(timestamp.split("T", 1)[0])
            except ValueError:
                continue
            dates_by_region.setdefault(code, []).append(day)
    return dates_by_region


def _listed_in_theaters(tmdb_id: int, region: str, released: list[date]) -> bool:
    # Regional list pages share the catalog cache. Bound the wait for optional theater data.
    deadline = time.monotonic() + 1.5
    page = 1
    while (remaining := deadline - time.monotonic()) > 0:
        try:
            listing = tmdb_get("/movie/now_playing", {"region": region, "page": page}, timeout=remaining)
        except APIError:
            return False
        if any(row.get("id") == tmdb_id for row in optional_object_rows(listing.get("results"))):
            return True
        window = listing.get("dates")
        minimum = window.get("minimum") if isinstance(window, dict) else None
        if isinstance(minimum, str) and max(released).isoformat() < minimum:
            return False
        total = listing.get("total_pages")
        if type(total) is not int or page >= min(total, 500):
            return False
        page += 1
    return False


def _title_availability(media_type: MediaType, tmdb_id: int, data: dict, providers: dict, region: str) -> dict:
    availability = availability_for(providers, region)
    if media_type != "movie":
        return availability
    dates_by_region = _theatrical_release_dates(data)
    availability["available_regions"] = sorted(set(availability["available_regions"]) | dates_by_region.keys())
    dates = dates_by_region.get(region, [])
    if dates:
        today = date.today()
        released = [day for day in dates if day <= today]
        if not released:
            availability["theatrical"] = {"status": "upcoming", "release_date": min(dates).isoformat()}
        elif _listed_in_theaters(tmdb_id, region, released):
            availability["theatrical"] = {"status": "in_theaters"}
    return availability


@router.get("/{media_type}/{tmdb_id}")
def title_details(media_type: MediaType, tmdb_id: int,
                  region: str = Query(default=DEFAULT_REGION, pattern="^[A-Za-z]{2}$")) -> dict:
    data, credits_key, providers = _title_with_providers(media_type, tmdb_id, allow_missing_availability=True)
    vote_average = data.get("vote_average")
    vote_count = data.get("vote_count")
    tmdb_vote_average = (vote_average if type(vote_average) in (int, float) and 0 <= vote_average <= 10
                         and type(vote_count) is int and vote_count > 0 else None)
    credits = data.get(credits_key)
    credits = credits if isinstance(credits, dict) else {}
    next_episode = data.get("next_episode_to_air") if media_type == "tv" else None
    last_episode = data.get("last_episode_to_air") if media_type == "tv" else None
    seasons = []
    for season in optional_object_rows(data.get("seasons")):
        number = season.get("season_number")
        if type(number) is not int or not 0 <= number <= 2147483647:
            continue
        name = season.get("name")
        count = season.get("episode_count")
        seasons.append({"season_number": number, "name": name if isinstance(name, str) and name.strip() else f"Season {number}",
                        "episode_count": count if type(count) is int and count >= 0 else 0})
    return {
        **summarize(data, media_type),
        "backdrop_path": data.get("backdrop_path"),
        "tmdb_vote_average": tmdb_vote_average,
        "series_status": data.get("status") if media_type == "tv" else None,
        "next_episode_air_date": next_episode.get("air_date") if isinstance(next_episode, dict) else None,
        "last_episode_to_air": {key: last_episode[key] for key in ("season_number", "episode_number")}
        if isinstance(last_episode, dict) and all(type(last_episode.get(key)) is int
                                                for key in ("season_number", "episode_number")) else None,
        "runtime": data.get("runtime") if media_type == "movie" else None,
        "genres": [genre["name"] for genre in optional_object_rows(data.get("genres"))
                   if isinstance(genre.get("name"), str) and genre["name"]],
        "creators": credited_people(optional_object_rows(data.get("created_by"))) if media_type == "tv" else [],
        "directors": directors(optional_object_rows(credits.get("crew"))) if media_type == "movie" else [],
        "seasons": seasons,
        "cast": [
            {
                "id": actor["id"],
                "name": actor["name"],
                "profile_path": actor.get("profile_path"),
                "characters": list(dict.fromkeys(
                    role["character"] for role in optional_object_rows(actor.get("roles"))
                    if isinstance(role.get("character"), str) and role["character"]
                )) if media_type == "tv" else ([actor["character"]] if isinstance(actor.get("character"), str) and actor["character"] else []),
            }
            for actor in optional_object_rows(credits.get("cast"))
            if type(actor.get("id")) is int and isinstance(actor.get("name"), str) and actor["name"]
        ],
        "availability": _title_availability(media_type, tmdb_id, data, providers, region.upper()),
    }


@router.get("/{media_type}/{tmdb_id}/availability")
def title_availability(media_type: MediaType, tmdb_id: int,
                       region: str = Query(default=DEFAULT_REGION, pattern="^[A-Za-z]{2}$")) -> dict:
    """Watch options for another country. Reuses the cached title response, so switching is cheap."""
    data, _, providers = _title_with_providers(media_type, tmdb_id)
    return _title_availability(media_type, tmdb_id, data, providers, region.upper())


def subscription_names(data: dict | None, provider_ids: set[int] | None = None) -> list[str] | None:
    regions = (data or {}).get("results")
    region = regions.get("US", {}) if isinstance(regions, dict) else None
    offers = region.get("flatrate", []) if isinstance(region, dict) else None
    if not isinstance(offers, list):
        return None
    names: dict[str, str] = {}
    for offer in offers:
        if not isinstance(offer, dict):
            continue
        if provider_ids is not None and (type(offer.get("provider_id")) is not int or offer["provider_id"] not in provider_ids):
            continue
        name = offer.get("provider_name")
        if isinstance(name, str) and name.strip():
            names.setdefault(name.strip().casefold(), name.strip())
    return list(names.values())


@router.get("/{media_type}/{tmdb_id}/subscriptions")
def title_subscriptions(media_type: MediaType, tmdb_id: int) -> dict:
    if tmdb_id <= 0:
        raise APIError(422, "invalid_title", "Title IDs must be positive.")
    data = tmdb_get(f"/{media_type}/{tmdb_id}/watch/providers")
    return {"items": subscription_names(data) or []}


def verified_season_episodes(data: dict, season: int) -> list[dict]:
    episodes = data.get("episodes")
    returned_season = data.get("season_number", season)
    if (type(returned_season) is not int or returned_season != season
            or not isinstance(episodes, list) or any(
                not isinstance(item, dict) or type(item.get("episode_number")) is not int
                or not 1 <= item["episode_number"] <= 2147483647 for item in episodes
            )):
        raise APIError(502, "catalog_upstream_error", "Episode information could not be verified.")
    return episodes


@router.get("/tv/{tmdb_id}/seasons/{season_number}")
def season_details(tmdb_id: int, season_number: int) -> dict:
    if tmdb_id <= 0 or season_number < 0:
        raise APIError(422, "invalid_title", "Invalid title or season number.")
    data = tmdb_get(f"/tv/{tmdb_id}/season/{season_number}")
    episodes = []
    for episode in verified_season_episodes(data, season_number):
        episodes.append({
            "episode_number": episode["episode_number"],
            "runtime": episode.get("runtime") if type(episode.get("runtime")) is int else None,
            "still_path": episode.get("still_path"),
            "name": episode["name"] if isinstance(episode.get("name"), str) else None,
            "overview": episode["overview"] if isinstance(episode.get("overview"), str) else "",
            "air_date": episode["air_date"] if isinstance(episode.get("air_date"), str) else None,
            "directors": directors(optional_object_rows(episode.get("crew"))),
        })
    return {"name": data.get("name"), "season_number": season_number, "episodes": episodes}
