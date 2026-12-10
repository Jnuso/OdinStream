"""Authenticated, owner-scoped saved title operations."""

from __future__ import annotations

import logging
from typing import Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Query, Response
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from app.accounts import current_user
from app.auth import AuthenticatedUser
from app.catalog import tmdb_get, verified_season_episodes
from app.db import user_connection
from app.errors import APIError
from app.recommendation_signals import MAX_ACTIVITY_SEEDS
from app.settings import Settings, get_settings

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/me/saved-titles", tags=["library"])
MediaType = Literal["movie", "tv"]
Status = Literal["watchlist", "watched", "watching", "completed", "paused", "dropped"]
LibraryGroup = Literal["in-progress", "watchlist", "history", "finished"]
GROUP_STATUSES: dict[LibraryGroup, list[str]] = {
    "in-progress": ["watching", "paused"],
    "watchlist": ["watchlist"],
    "history": ["watched", "completed", "dropped"],
    "finished": ["watched", "completed"],
}
ALLOWED = {"movie": {"watchlist", "watched"},
           "tv": {"watchlist", "watching", "completed", "paused", "dropped"}}
COLUMNS = "id, media_type, tmdb_id, status, created_at, updated_at"


class CreateTitle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    media_type: MediaType
    tmdb_id: StrictInt = Field(gt=0, le=9223372036854775807)
    status: Status


class UpdateTitle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Status


def validate_status(media_type: str, status: str) -> None:
    if status not in ALLOWED[media_type]:
        raise APIError(422, "invalid_status", "That status is not valid for this type of title.")


class PostgresLibraryStore:
    def __init__(self, database_url: str) -> None:
        self.database_url = database_url

    def run(self, user_id: str, query: str, parameters: tuple, *, many: bool = False):
        try:
            with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
                cursor = conn.execute(query, parameters)
                return cursor.fetchall() if many else cursor.fetchone()
        except psycopg.errors.UniqueViolation as exc:
            raise APIError(409, "duplicate_title", "This title is already in your library.") from exc
        except psycopg.Error as exc:
            logger.exception("Library database query failed")
            raise APIError(503, "library_unavailable", "Your library is unavailable right now. Try again.") from exc

    def list(self, user_id: str, media_type: str | None, status: str | None, limit: int | None = None, offset: int = 0, *, group: LibraryGroup | None = None):
        statuses = GROUP_STATUSES[group] if group else None
        return self.run(user_id, f"""select {COLUMNS} from public.saved_titles
            where user_id = %s and (%s::text is null or media_type = %s)
              and (%s::text is null or status = %s)
              and (%s::text[] is null or status = any(%s::text[]))
            order by case when %s::text = 'in-progress' and status = 'paused' then 1 else 0 end,
                     created_at desc, id desc limit %s offset %s""",
            (user_id, media_type, media_type, status, status, statuses, statuses, group, limit, offset), many=True)

    def excluded_candidates(self, user_id: str, keys: set[tuple[str, int]]) -> set[tuple[str, int]]:
        if not keys:
            return set()
        kinds, ids = zip(*keys)
        # Stop at the first match per candidate so PostgreSQL doesn't hash the viewer's full history.
        rows = self.run(user_id, """
            select k.media_type, k.tmdb_id
            from unnest(%s::text[], %s::bigint[]) as k(media_type, tmdb_id)
            cross join lateral (
                select 1 from public.saved_titles s where s.user_id = %s
                  and (s.media_type, s.tmdb_id) = (k.media_type, k.tmdb_id)
                union all
                select 1 from public.favorite_titles f where f.user_id = %s
                  and (f.media_type, f.tmdb_id) = (k.media_type, k.tmdb_id)
                union all
                select 1 from public.posts p where p.user_id = %s
                  and p.season_number is null
                  and (p.media_type, p.tmdb_id) = (k.media_type, k.tmdb_id)
                limit 1
            ) matched
            """, (list(kinds), list(ids), user_id, user_id, user_id), many=True)
        return {(row["media_type"], row["tmdb_id"]) for row in rows}

    def recommendation_titles(self, user_id: str) -> list[dict]:
        # Only the top titles per status can make the final shortlist.
        return self.run(user_id, """
            with eligible_saved as not materialized (
                select s.user_id, s.media_type, s.tmdb_id, s.status, s.updated_at
                from public.saved_titles s
                where s.user_id = %s
                  and not exists (select 1 from public.favorite_titles f where f.user_id = s.user_id
                                  and (f.media_type, f.tmdb_id) = (s.media_type, s.tmdb_id))
                  and not exists (select 1 from public.posts p where p.user_id = s.user_id
                                  and p.season_number is null
                                  and (p.media_type, p.tmdb_id) = (s.media_type, s.tmdb_id))
            ), recent_by_status as (
                select recent.*, null::timestamptz as recent_episode_at
                from (values ('watched'), ('completed'), ('watchlist'), ('dropped')) as states(status)
                cross join lateral (
                    select s.media_type, s.tmdb_id, s.status, s.updated_at
                    from eligible_saved s
                    where s.status = states.status and s.status in ('watched', 'completed', 'watchlist', 'dropped')
                    order by s.updated_at desc, s.media_type desc, s.tmdb_id desc limit %s
                ) recent
            ), recent_progress as (
                select s.media_type, s.tmdb_id, s.status, s.updated_at, progress.recent_episode_at
                from eligible_saved s
                cross join lateral (
                    select max(recent.watched_at) as recent_episode_at
                    from (
                        select w.watched_at from public.watched_episodes w
                        where w.user_id = s.user_id and w.tmdb_id = s.tmdb_id
                          and w.watched_at >= statement_timestamp() - interval '30 days'
                        order by w.watched_at desc limit 2
                    ) recent
                    having count(*) = 2
                ) progress
                where s.media_type = 'tv' and s.status = 'watching'
                order by progress.recent_episode_at desc, s.media_type desc, s.tmdb_id desc limit %s
            ), ranked as (
                select *, row_number() over (
                    partition by case when status in ('watchlist', 'dropped') then status else 'history' end
                    order by coalesce(recent_episode_at, updated_at) desc, media_type desc, tmdb_id desc
                ) as position
                from (select * from recent_by_status union all select * from recent_progress) as activity
            )
            select media_type, tmdb_id, status, updated_at, recent_episode_at
            from ranked where position <= %s
            """, (user_id, MAX_ACTIVITY_SEEDS, MAX_ACTIVITY_SEEDS, MAX_ACTIVITY_SEEDS), many=True)

    def create(self, user_id: str, media_type: str, tmdb_id: int, status: str):
        return self.run(user_id, f"""insert into public.saved_titles (user_id, media_type, tmdb_id, status)
            values (%s, %s, %s, %s) returning {COLUMNS}""", (user_id, media_type, tmdb_id, status))

    def import_movies(self, user_id: str, titles: list[tuple[int, str]]) -> int:
        ids, statuses = zip(*titles)
        rows = self.run(user_id, """
            insert into public.saved_titles (user_id, media_type, tmdb_id, status)
            select %s::uuid, 'movie', t.tmdb_id, t.status
            from unnest(%s::bigint[], %s::text[]) as t(tmdb_id, status)
            order by t.tmdb_id
            on conflict (user_id, media_type, tmdb_id) do nothing returning tmdb_id
            """, (user_id, list(ids), list(statuses)), many=True)
        return len(rows)

    def import_tv(self, user_id: str, rows: list[dict]) -> dict:
        return self.run(user_id, """
            with source as (
                select * from jsonb_to_recordset(%s) as r(tmdb_id bigint, season_number integer,
                    episode_number integer, watched_at timestamptz)
            ), saved as (
                insert into public.saved_titles (user_id, media_type, tmdb_id, status)
                select %s::uuid, 'tv', tmdb_id, case when bool_or(episode_number is not null)
                    then 'watching' else 'watchlist' end
                from source group by tmdb_id order by tmdb_id
                on conflict (user_id, media_type, tmdb_id) do nothing returning tmdb_id
            ), marked as (
                insert into public.watched_episodes (user_id, tmdb_id, season_number, episode_number, watched_at)
                select %s::uuid, tmdb_id, season_number, episode_number, coalesce(watched_at, statement_timestamp())
                from source where episode_number is not null
                order by tmdb_id, season_number, episode_number
                on conflict (user_id, tmdb_id, season_number, episode_number) do nothing returning tmdb_id
            )
            select (select count(*) from saved) as shows_added, (select count(*) from marked) as episodes_added
        """, (Jsonb(rows), user_id, user_id))

    def get(self, user_id: str, entry_id: UUID):
        return self.run(user_id, f"select {COLUMNS} from public.saved_titles where user_id = %s and id = %s",
                        (user_id, entry_id))

    def update(self, user_id: str, entry_id: UUID, status: str):
        return self.run(user_id, f"""update public.saved_titles set status = %s
            where user_id = %s and id = %s returning {COLUMNS}""", (status, user_id, entry_id))

    def delete(self, user_id: str, entry_id: UUID):
        return self.run(user_id, "delete from public.saved_titles where user_id = %s and id = %s returning id",
                        (user_id, entry_id))

    def episodes(self, user_id: str, entry_id: UUID):
        return self.run(user_id, """select w.season_number, w.episode_number, w.watch_order
            from public.watched_episodes w join public.saved_titles s
              on s.user_id = w.user_id and s.tmdb_id = w.tmdb_id and s.media_type = 'tv'
            where s.user_id = %s and s.id = %s
            order by w.watched_at desc, w.watch_order desc, w.season_number desc, w.episode_number desc""",
            (user_id, entry_id), many=True)

    def mark_episodes(self, user_id: str, entry_id: UUID, season: int, numbers: list[int], *,
                      bulk: bool = False, completion_counts: dict[int, int] | None = None) -> None:
        conflict = "do update set watched_at = excluded.watched_at, watch_order = excluded.watch_order" if bulk else "do nothing"
        try:
            with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
                # Serialize marks for the same title before checking whether the series is complete.
                entry = conn.execute("""select tmdb_id, status from public.saved_titles
                    where user_id = %s and id = %s and media_type = 'tv' for update""",
                    (user_id, entry_id)).fetchone()
                if entry is None:
                    raise APIError(404, "title_not_found", "Saved title not found.")
                tmdb_id = entry["tmdb_id"]
                conn.execute(f"""insert into public.watched_episodes
                    (user_id, tmdb_id, season_number, episode_number, watched_at, watch_order)
                    select %s, %s, %s, n, statement_timestamp(), nextval('public.watched_episode_order_seq')
                    from unnest(%s::integer[]) as n order by n
                    on conflict (user_id, tmdb_id, season_number, episode_number) {conflict}""",
                    (user_id, tmdb_id, season, numbers))
                if entry["status"] == "completed":
                    return
                status = "watching"
                if completion_counts:
                    watched = conn.execute("""select season_number, count(*) as episodes
                        from public.watched_episodes
                        join unnest(%s::integer[], %s::integer[]) as expected(season, episodes)
                            on season_number = expected.season and episode_number <= expected.episodes
                        where user_id = %s and tmdb_id = %s group by season_number""",
                        (list(completion_counts), list(completion_counts.values()), user_id, tmdb_id)).fetchall()
                    if {row["season_number"]: row["episodes"] for row in watched} == completion_counts:
                        status = "completed"
                if entry["status"] != status:
                    conn.execute("update public.saved_titles set status = %s where user_id = %s and id = %s",
                                 (status, user_id, entry_id))
        except psycopg.Error as exc:
            logger.exception("Library episode save failed")
            raise APIError(503, "library_unavailable", "Your library is unavailable right now. Try again.") from exc

    def unmark_episodes(self, user_id: str, entry_id: UUID, season: int, numbers: list[int] | None = None):
        return self.run(user_id, """delete from public.watched_episodes w using public.saved_titles s
            where s.user_id = %s and s.id = %s and s.media_type = 'tv'
            and w.user_id = s.user_id and w.tmdb_id = s.tmdb_id and w.season_number = %s
            and (%s::integer[] is null or w.episode_number = any(%s::integer[])) returning w.episode_number""",
            (user_id, entry_id, season, numbers, numbers), many=True)


def library_store(settings: Settings = Depends(get_settings)) -> PostgresLibraryStore:
    if not settings.database_url:
        raise APIError(503, "library_unavailable", "Your library is not configured.")
    return PostgresLibraryStore(settings.database_url)


def tv_entry(store: PostgresLibraryStore, user_id: str, entry_id: UUID) -> dict:
    entry = store.get(user_id, entry_id)
    if entry is None:
        raise APIError(404, "title_not_found", "Saved title not found.")
    if entry["media_type"] != "tv":
        raise APIError(422, "invalid_title", "Episode tracking is only available for TV shows.")
    return entry


def season_numbers(tmdb_id: int, season: int) -> list[int]:
    try:
        data = tmdb_get(f"/tv/{tmdb_id}/season/{season}")
    except APIError as exc:
        if exc.status_code == 404:
            raise APIError(422, "invalid_season", "This season could not be found.") from exc
        raise
    return sorted({item["episode_number"] for item in verified_season_episodes(data, season)})


def completed_series_counts(entry: dict) -> dict[int, int]:
    if entry["status"] == "completed":
        return {}
    try:
        data = tmdb_get(f"/tv/{entry['tmdb_id']}", timeout=2.0)
    except APIError:
        # Series metadata is optional once TMDB has verified the episodes being marked.
        return {}
    seasons = data.get("seasons")
    if data.get("status") not in ("Ended", "Canceled") or not isinstance(seasons, list):
        return {}
    counts = {}
    for season in seasons:
        if not isinstance(season, dict) or type(season.get("season_number")) is not int:
            return {}
        number = season["season_number"]
        if number <= 0:
            continue
        count = season.get("episode_count")
        if type(count) is not int or not 0 < count <= 2147483647 or number > 2147483647 or number in counts:
            return {}
        counts[number] = count
    return counts


@router.get("/{entry_id}/episodes")
def list_episodes(entry_id: UUID, user: AuthenticatedUser = Depends(current_user),
                  store: PostgresLibraryStore = Depends(library_store)):
    tv_entry(store, user.id, entry_id)
    rows = store.episodes(user.id, entry_id)
    items = [{"season_number": row["season_number"], "episode_number": row["episode_number"]} for row in rows]
    return {"items": sorted(items, key=lambda item: (item["season_number"], item["episode_number"])), "last_watched": items[0] if items else None}


@router.put("/{entry_id}/seasons/{season}/episodes/{episode}", status_code=204)
def mark_episode(entry_id: UUID, season: int, episode: int, user: AuthenticatedUser = Depends(current_user),
                 store: PostgresLibraryStore = Depends(library_store)):
    if season < 0 or season > 2147483647 or episode <= 0 or episode > 2147483647:
        raise APIError(422, "invalid_episode", "Invalid season or episode number.")
    entry = tv_entry(store, user.id, entry_id)
    if episode not in season_numbers(entry["tmdb_id"], season):
        raise APIError(422, "invalid_episode", "This episode could not be found.")
    store.mark_episodes(user.id, entry_id, season, [episode], completion_counts=completed_series_counts(entry))
    return Response(status_code=204)


@router.delete("/{entry_id}/seasons/{season}/episodes/{episode}", status_code=204)
def unmark_episode(entry_id: UUID, season: int, episode: int, user: AuthenticatedUser = Depends(current_user),
                   store: PostgresLibraryStore = Depends(library_store)):
    if season < 0 or season > 2147483647 or episode <= 0 or episode > 2147483647:
        raise APIError(422, "invalid_episode", "Invalid season or episode number.")
    tv_entry(store, user.id, entry_id)
    store.unmark_episodes(user.id, entry_id, season, [episode])
    return Response(status_code=204)


@router.put("/{entry_id}/seasons/{season}/episodes", status_code=204)
def mark_season(entry_id: UUID, season: int, user: AuthenticatedUser = Depends(current_user),
                store: PostgresLibraryStore = Depends(library_store)):
    if season < 0 or season > 2147483647:
        raise APIError(422, "invalid_season", "Invalid season number.")
    entry = tv_entry(store, user.id, entry_id)
    numbers = season_numbers(entry["tmdb_id"], season)
    if not numbers:
        raise APIError(422, "empty_season", "No episode information is available for this season.")
    store.mark_episodes(user.id, entry_id, season, numbers, bulk=True, completion_counts=completed_series_counts(entry))
    return Response(status_code=204)


@router.delete("/{entry_id}/seasons/{season}/episodes", status_code=204)
def unmark_season(entry_id: UUID, season: int, user: AuthenticatedUser = Depends(current_user),
                  store: PostgresLibraryStore = Depends(library_store)):
    if season < 0 or season > 2147483647:
        raise APIError(422, "invalid_season", "Invalid season number.")
    tv_entry(store, user.id, entry_id)
    store.unmark_episodes(user.id, entry_id, season)
    return Response(status_code=204)


@router.get("")
def list_titles(media_type: MediaType | None = Query(default=None), status: Status | None = Query(default=None),
                group: LibraryGroup | None = Query(default=None),
                limit: int = Query(default=20, ge=1, le=50), offset: int = Query(default=0, ge=0),
                user: AuthenticatedUser = Depends(current_user), store: PostgresLibraryStore = Depends(library_store)):
    group_filter = {"group": group} if group is not None else {}
    rows = store.list(user.id, media_type, status, limit + 1, offset, **group_filter)
    return {"items": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.post("", status_code=201)
def create_title(body: CreateTitle, user: AuthenticatedUser = Depends(current_user),
                 store: PostgresLibraryStore = Depends(library_store)):
    validate_status(body.media_type, body.status)
    try:
        title = tmdb_get(f"/{body.media_type}/{body.tmdb_id}")
    except APIError as exc:
        if exc.status_code == 404:
            raise APIError(404, "title_not_found", "This title does not exist for the selected media type.") from exc
        raise
    if title.get("id") != body.tmdb_id:
        raise APIError(502, "catalog_upstream_error", "The title could not be verified. Try again.")
    return store.create(user.id, body.media_type, body.tmdb_id, body.status)


@router.patch("/{entry_id}")
def update_title(entry_id: UUID, body: UpdateTitle, user: AuthenticatedUser = Depends(current_user),
                 store: PostgresLibraryStore = Depends(library_store)):
    entry = store.get(user.id, entry_id)
    if entry is None:
        raise APIError(404, "title_not_found", "Saved title not found.")
    validate_status(entry["media_type"], body.status)
    updated = store.update(user.id, entry_id, body.status)
    if updated is None:
        raise APIError(404, "title_not_found", "Saved title not found.")
    return updated


@router.delete("/{entry_id}", status_code=204)
def delete_title(entry_id: UUID, user: AuthenticatedUser = Depends(current_user),
                 store: PostgresLibraryStore = Depends(library_store)):
    if store.delete(user.id, entry_id) is None:
        raise APIError(404, "title_not_found", "Saved title not found.")
    return Response(status_code=204)
