"""Signed-in account identity and preferences."""

import logging
import os
import re
from app.tmdb_resilience import get_catalog_executor
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Body, Depends, Header, Request
from pydantic import BaseModel, ConfigDict, Field

from app.auth import AuthenticatedUser, authenticate
from app.db import user_connection
from app.errors import APIError
from app.preferences import (
    FAVORITE_GENRES,
    STREAMING_SERVICES,
    PostgresPreferenceStore,
    PreferenceStore,
    normalize_choices,
)
from app.settings import Settings, get_settings

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/me", tags=["account"])


def current_user(
    request: Request,
    authorization: Annotated[str | None, Header()] = None,
    settings: Settings = Depends(get_settings),
) -> AuthenticatedUser:
    user = authenticate(authorization, settings)
    # Use raw ASGI scope path (not request.url.path) to prevent Host-header path divergence (CVE-2026-48710).
    raw_path = request.scope.get("path", "")
    # Setup and account deletion remain available to accounts that have not finished setup.
    exempt = raw_path == "/api/me/setup" or (raw_path == "/api/me" and request.method == "DELETE")
    if settings.database_url and not exempt and not setup_complete(user.id, settings.database_url):
        raise APIError(403, "setup_required", "Complete account setup to continue.")
    request.state.authenticated_user_id = user.id
    return user


def setup_complete(user_id: str, database_url: str) -> bool:
    try:
        with user_connection(database_url, user_id) as conn:
            row = conn.execute("select setup_complete from public.profiles where user_id = %s", (user_id,)).fetchone()
            return bool(row and row[0])
    except psycopg.Error as exc:
        logger.exception("Failed checking setup_complete for user")
        raise APIError(503, "account_unavailable", "Account setup is temporarily unavailable.") from exc


def preference_store(settings: Settings = Depends(get_settings)) -> PreferenceStore:
    if not settings.database_url:
        raise APIError(
            503,
            "preferences_unavailable",
            "Account preferences are not configured.",
        )
    return PostgresPreferenceStore(settings.database_url)


@router.get("")
def read_me(user: AuthenticatedUser = Depends(current_user)) -> dict[str, str | None]:
    return {"id": user.id, "email": user.email}


@router.get("/preferences")
def read_preferences(
    user: AuthenticatedUser = Depends(current_user),
    store: PreferenceStore = Depends(preference_store),
) -> dict[str, list[str]]:
    return store.get(user.id)


@router.put("/preferences")
def update_preferences(
    body: Annotated[dict[str, Any], Body()],
    user: AuthenticatedUser = Depends(current_user),
    store: PreferenceStore = Depends(preference_store),
) -> dict[str, list[str]]:
    if not isinstance(body, dict):
        raise APIError(422, "invalid_preferences", "Preferences must be an object.")
    genres = normalize_choices(body.get("favorite_genres"), FAVORITE_GENRES, "Favorite genres")
    services = normalize_streaming_services(body.get("streaming_services"), user, store)
    return store.save(user.id, genres, services)


def normalize_streaming_services(
    values: object, user: AuthenticatedUser | None = None, store: PreferenceStore | None = None,
) -> list[str]:
    allowed = STREAMING_SERVICES
    if isinstance(values, list) and any(isinstance(name, str) and name not in allowed for name in values):
        from app.catalog import streaming_providers

        if store is not None and user is not None:
            allowed += tuple(store.get(user.id)["streaming_services"])
        if os.environ.get("TMDB_READ_ACCESS_TOKEN", "").strip() and any(name not in allowed for name in values):
            allowed += tuple(item["name"] for item in streaming_providers())
    return normalize_choices(values, allowed, "Streaming services")


FavoriteId = Annotated[int, Field(strict=True, gt=0, le=2147483647)]


class SetupTitle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    media_type: Literal["movie", "tv"]
    id: FavoriteId


class SetupInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=3, max_length=30)
    visibility: Literal["public", "private"]
    favorite_genres: list[str] = Field(default_factory=list)
    streaming_services: list[str] = Field(default_factory=list)
    favorite_titles: list[SetupTitle] = Field(default_factory=list)
    favorite_people: list[FavoriteId] = Field(default_factory=list)


def verify_setup_favorites(body: SetupInput) -> tuple[list[dict], list[dict]]:
    # Catalog depends on the account authentication dependency.
    from app.catalog import person_details
    from app.favorite_titles import verify_title

    title_keys = dict.fromkeys((title.media_type, title.id) for title in body.favorite_titles)
    person_ids = dict.fromkeys(body.favorite_people)
    if not title_keys and not person_ids:
        return [], []
    pool = get_catalog_executor()
    titles = list(pool.map(lambda key: verify_title(*key), title_keys))
    people = list(pool.map(person_details, person_ids))
    return titles, people


@router.get("/setup")
def get_setup(user: AuthenticatedUser = Depends(current_user), settings: Settings = Depends(get_settings)) -> dict:
    if not settings.database_url:
        raise APIError(503, "account_unavailable", "Account setup is not configured.")
    return {"setup_complete": setup_complete(user.id, settings.database_url)}


@router.put("/setup")
def complete_setup(
    body: SetupInput,
    user: AuthenticatedUser = Depends(current_user),
    settings: Settings = Depends(get_settings),
) -> dict:
    username = body.username.strip()
    if not re.fullmatch(r"[A-Za-z0-9_.]{3,30}", username):
        raise APIError(422, "invalid_username", "Usernames use 3-30 letters, numbers, dots or underscores.")
    if len(body.favorite_titles) + len(body.favorite_people) > 20:
        raise APIError(422, "too_many_favorites", "Choose at most 20 favorites during setup.")
    if (body.favorite_titles or body.favorite_people or body.streaming_services) and settings.database_url:
        if setup_complete(user.id, settings.database_url):
            raise APIError(409, "setup_already_complete", "Account setup is already complete.")
    genres = normalize_choices(body.favorite_genres, FAVORITE_GENRES, "Favorite genres")
    services = normalize_streaming_services(body.streaming_services)
    if not settings.database_url:
        raise APIError(503, "account_unavailable", "Account setup is not configured.")
    from app.favorite_people import insert_person
    from app.favorite_titles import insert_title

    titles, people = verify_setup_favorites(body)
    try:
        with user_connection(settings.database_url, user.id) as conn:
            row = conn.execute(
                """update public.profiles
                set handle = %s, display_name = %s, visibility = %s, setup_complete = true
                where user_id = %s and not setup_complete returning user_id""",
                (username, username, body.visibility, user.id),
            ).fetchone()
            if row is None:
                raise APIError(409, "setup_already_complete", "Account setup is already complete.")
            conn.execute(
                """insert into public.user_preferences (user_id, favorite_genres, streaming_services)
                values (%s, %s, %s) on conflict (user_id) do update
                set favorite_genres = excluded.favorite_genres, streaming_services = excluded.streaming_services""",
                (user.id, genres, services),
            )
            for title in titles:
                insert_title(conn, user.id, title)
            for person in people:
                insert_person(conn, user.id, person)
    except psycopg.errors.UniqueViolation as exc:
        raise APIError(409, "duplicate_handle", "That username is already taken.") from exc
    except psycopg.Error as exc:
        logger.exception("Failed completing account setup")
        raise APIError(503, "account_unavailable", "Account setup is temporarily unavailable.") from exc
    return {"setup_complete": True, "username": username, "visibility": body.visibility}
