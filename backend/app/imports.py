"""Match and import films into the signed-in user's private library."""

from collections.abc import Callable, Sequence
from concurrent.futures import FIRST_EXCEPTION, wait
from datetime import datetime
from threading import BoundedSemaphore
from typing import Annotated, Literal, TypeVar
from unicodedata import category, normalize

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from app.accounts import current_user
from app.auth import AuthenticatedUser
from app.catalog import tmdb_get
from app.errors import APIError
from app.library import PostgresLibraryStore, library_store
from app.tmdb_resilience import get_catalog_executor

router = APIRouter(prefix="/api/me/import", tags=["library import"])
MAX_BATCH_SIZE = 25
TMDB_LOOKUP_TIMEOUT = 3.0
MAX_TMDB_ID = 2**53 - 1
_import_slots = BoundedSemaphore(2)
T = TypeVar("T")
R = TypeVar("R")
MovieStatus = Literal["watched", "watchlist"]


class ImportModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class MatchRow(ImportModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    year: int = Field(ge=1870, le=2100)
    status: MovieStatus


class MatchBatch(ImportModel):
    rows: list[MatchRow] = Field(min_length=1, max_length=MAX_BATCH_SIZE)


class CommitRow(ImportModel):
    media_type: Literal["movie"]
    tmdb_id: int = Field(gt=0, le=MAX_TMDB_ID)
    status: MovieStatus


class CommitBatch(ImportModel):
    rows: list[CommitRow] = Field(min_length=1, max_length=MAX_BATCH_SIZE)


class TvImportRow(ImportModel):
    tmdb_id: int = Field(gt=0, le=MAX_TMDB_ID)
    season_number: int | None = Field(default=None, ge=0, le=2**31 - 1)
    episode_number: int | None = Field(default=None, gt=0, le=2**31 - 1)
    episode_tmdb_id: int | None = Field(default=None, gt=0, le=MAX_TMDB_ID)
    watched_at: str | None = Field(default=None, max_length=40)

    @field_validator("watched_at")
    @classmethod
    def check_watch_date(cls, value: str | None) -> str | None:
        if value is None:
            return None
        parsed = datetime.fromisoformat(value)
        if parsed.utcoffset() is None or not 1900 <= parsed.year <= 2100:
            raise ValueError("Use a watch date with a timezone between 1900 and 2100.")
        return parsed.isoformat()

    @model_validator(mode="after")
    def check_episode(self):
        if (self.season_number is None) != (self.episode_number is None):
            raise ValueError("Episode history needs a season number and episode number.")
        if self.episode_number is None and (self.watched_at is not None or self.episode_tmdb_id is not None):
            raise ValueError("Watch dates and episode IDs belong to episode rows.")
        return self


class TvImportBatch(ImportModel):
    rows: list[TvImportRow] = Field(min_length=1, max_length=MAX_BATCH_SIZE)


class Candidate(BaseModel):
    tmdb_id: int
    name: str
    year: int | None
    poster_path: str | None = None
    overview: str | None = None
    release_date: str | None = None


class MatchResult(BaseModel):
    state: Literal["matched", "review", "not_found"]
    candidates: list[Candidate]


class MatchResponse(BaseModel):
    results: list[MatchResult]


class CommitResponse(BaseModel):
    inserted: int
    skipped: int
    unavailable: list[int]


def title_key(title: str) -> str:
    # Ignore casing, accent marks and punctuation. Preserve the word boundaries.
    characters = (
        char if char.isalnum() else " "
        for char in normalize("NFKD", title.casefold())
        if not category(char).startswith("M")
    )
    return " ".join("".join(characters).split())


def movie_candidates(name: str, year: int | None = None) -> tuple[list[tuple[Candidate, set[str]]], bool]:
    params: dict[str, str | int] = {"query": name, "include_adult": "false"}
    if year is not None:
        params["year"] = year
    data = tmdb_get("/search/movie", params, timeout=TMDB_LOOKUP_TIMEOUT)
    results = data.get("results")
    pages = data.get("total_pages")
    if not isinstance(results, list) or type(pages) is not int or pages < 0:
        raise APIError(502, "catalog_upstream_error", "Movie search results could not be read. Try again.")

    movies: dict[int, tuple[Candidate, set[str]]] = {}
    for item in results:
        if not isinstance(item, dict) or item.get("adult"):
            continue
        tmdb_id, title = item.get("id"), item.get("title")
        if (type(tmdb_id) is not int or not 0 < tmdb_id <= MAX_TMDB_ID
                or not isinstance(title, str) or not title.strip()):
            continue
        release_date = item.get("release_date")
        release_year = release_date[:4] if isinstance(release_date, str) else ""
        year_value = int(release_year) if release_year.isdecimal() else None
        poster = item.get("poster_path")
        overview = item.get("overview")
        candidate = Candidate(
            tmdb_id=tmdb_id, name=title, year=year_value,
            poster_path=poster if isinstance(poster, str) else None,
            overview=overview if isinstance(overview, str) else None,
            release_date=release_date if isinstance(release_date, str) else None,
        )
        keys = {title_key(title)}
        if isinstance(original := item.get("original_title"), str):
            keys.add(title_key(original))
        movies[tmdb_id] = (candidate, keys)
    return list(movies.values()), pages <= 1


def match_movie(row: MatchRow) -> MatchResult:
    candidates, complete = movie_candidates(row.name, row.year)
    fallback = not candidates
    if fallback:
        candidates, complete = movie_candidates(row.name)
    if not candidates:
        return MatchResult(state="not_found", candidates=[])

    key = title_key(row.name)
    exact = [candidate for candidate, keys in candidates if key and key in keys]
    eligible = exact if fallback else [
        candidate for candidate in exact if candidate.year is not None and abs(row.year - candidate.year) <= 1
    ]
    if complete and len(eligible) == 1:
        return MatchResult(state="matched", candidates=eligible)

    exact_ids = {candidate.tmdb_id for candidate in exact}
    review = exact + [candidate for candidate, _ in candidates if candidate.tmdb_id not in exact_ids]
    return MatchResult(state="review", candidates=review[:8])


def verified_movie(tmdb_id: int) -> bool:
    try:
        title = tmdb_get(f"/movie/{tmdb_id}", timeout=TMDB_LOOKUP_TIMEOUT)
    except APIError as exc:
        if exc.status_code == 404:
            return False
        raise
    if title.get("id") != tmdb_id:
        raise APIError(502, "catalog_upstream_error", "A movie could not be verified. Try again.")
    return True


def tv_catalog_entry(key: tuple[int, int | None]) -> dict | None:
    tmdb_id, season = key
    path = f"/tv/{tmdb_id}" if season is None else f"/tv/{tmdb_id}/season/{season}"
    try:
        details = tmdb_get(path, timeout=TMDB_LOOKUP_TIMEOUT)
    except APIError as exc:
        if exc.status_code == 404:
            return None
        raise
    if (season is None and details.get("id") == tmdb_id) or (
            season is not None and details.get("season_number") == season and isinstance(details.get("episodes"), list)):
        return details
    raise APIError(502, "catalog_upstream_error", "A TV show or season could not be verified. Try again.")


def valid_tv_row(row: TvImportRow, details: dict | None) -> bool:
    if details is None:
        return False
    if row.season_number is None:
        return True
    return any(isinstance(episode, dict) and episode.get("episode_number") == row.episode_number
               and (row.episode_tmdb_id is None or episode.get("id") == row.episode_tmdb_id)
               for episode in details["episodes"])


def run_lookups(worker: Callable[[T], R], items: Sequence[T]) -> list[R]:
    if not _import_slots.acquire(blocking=False):
        raise APIError(503, "import_busy", "Library imports are busy right now. Try again shortly.")
    futures = []
    try:
        executor = get_catalog_executor()
        for item in items:
            try:
                futures.append(executor.submit(worker, item))
            except RuntimeError as exc:
                raise APIError(503, "catalog_unavailable", "Movie data is unavailable. Try again.") from exc
        done, pending = wait(futures, timeout=24, return_when=FIRST_EXCEPTION)
        if pending:
            for future in done:
                future.result()
            raise APIError(503, "catalog_unavailable", "Movie data is taking too long. Try again.")
        return [future.result() for future in futures]
    finally:
        for future in futures:
            future.cancel()
        _import_slots.release()


@router.post("/match")
def match_titles(body: MatchBatch, _user: AuthenticatedUser = Depends(current_user)) -> MatchResponse:
    return MatchResponse(results=run_lookups(match_movie, body.rows))


@router.post("/commit")
def commit_titles(body: CommitBatch, user: AuthenticatedUser = Depends(current_user),
                  store: PostgresLibraryStore = Depends(library_store)) -> CommitResponse:
    titles: dict[int, MovieStatus] = {}
    for row in body.rows:
        if row.tmdb_id not in titles or row.status == "watched":
            titles[row.tmdb_id] = row.status

    ids = sorted(titles)
    verified = run_lookups(verified_movie, ids)
    available = [(tmdb_id, titles[tmdb_id]) for tmdb_id, exists in zip(ids, verified) if exists]
    inserted = store.import_movies(user.id, available) if available else 0
    return CommitResponse(inserted=inserted, skipped=len(body.rows) - inserted,
                          unavailable=[tmdb_id for tmdb_id, exists in zip(ids, verified) if not exists])


@router.post("/tv")
def import_tv(body: TvImportBatch, user: AuthenticatedUser = Depends(current_user),
              store: PostgresLibraryStore = Depends(library_store)) -> dict:
    keys = list(dict.fromkeys((row.tmdb_id, row.season_number) for row in body.rows))
    metadata = dict(zip(keys, run_lookups(tv_catalog_entry, keys)))
    valid: dict[tuple[int, int | None, int | None], TvImportRow] = {}
    unavailable = []
    for index, row in enumerate(body.rows):
        if not valid_tv_row(row, metadata[row.tmdb_id, row.season_number]):
            unavailable.append(index)
            continue
        key = row.tmdb_id, row.season_number, row.episode_number
        previous = valid.get(key)
        if previous is None or (row.watched_at and (not previous.watched_at or
                datetime.fromisoformat(row.watched_at) > datetime.fromisoformat(previous.watched_at))):
            valid[key] = row
    counts = store.import_tv(user.id, [row.model_dump(exclude={"episode_tmdb_id"}) for row in valid.values()]) if valid else {
        "shows_added": 0, "episodes_added": 0,
    }
    return {**counts, "unavailable": unavailable}
