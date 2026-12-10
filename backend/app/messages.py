"""Private messages between friends (people who follow each other).

A message has text, an attached movie, show or episode, or both. The database enforces who may
send (current mutual follows, no block in either direction) and who may read (the two people in
the conversation). History stays readable after an unfollow; a block hides it.
"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from psycopg import errors
from psycopg.rows import dict_row
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.accounts import current_user
from app.auth import AuthenticatedUser
from app.catalog import tmdb_get
from app.db import user_connection
from app.errors import APIError
from app.settings import Settings, get_settings
from app.title_shares import _title_snapshot

router = APIRouter()
TitleId = Annotated[int, Field(ge=1, le=2147483647)]

_VIEWER = "nullif(current_setting('app.user_id', true), '')::uuid"
_MUTUAL = f"""exists(select 1 from public.follows f where f.follower_id = {_VIEWER} and f.followee_id = %(friend)s
        and f.status = 'following')
    and exists(select 1 from public.follows f where f.follower_id = %(friend)s and f.followee_id = {_VIEWER}
        and f.status = 'following')"""
_MESSAGE_COLUMNS = """m.id, m.sender_id, m.recipient_id, m.body, m.media_type, m.tmdb_id, m.title_name,
    m.poster_path, m.release_date, m.season_number, m.episode_number, m.episode_name, m.created_at, m.read_at"""


class TitleAttachment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    media_type: Literal["movie", "tv"]
    tmdb_id: TitleId
    season_number: int | None = Field(default=None, ge=0, le=1000)
    episode_number: int | None = Field(default=None, ge=1, le=10000)

    @model_validator(mode="after")
    def episode_needs_show(self) -> "TitleAttachment":
        if (self.season_number is None) != (self.episode_number is None):
            raise ValueError("Choose both a season and an episode.")
        if self.season_number is not None and self.media_type != "tv":
            raise ValueError("Only shows have episodes.")
        return self


class MessageInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str | None = Field(default=None, max_length=2000)
    title: TitleAttachment | None = None

    @field_validator("body")
    @classmethod
    def clean_body(cls, value: str | None) -> str | None:
        if value and "\x00" in value:
            raise ValueError("Enter a message without null characters.")
        return (value.strip() or None) if value else None

    @model_validator(mode="after")
    def has_content(self) -> "MessageInput":
        if self.body is None and self.title is None:
            raise ValueError("Write a message or attach a title.")
        return self


class ReadMessagesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message_ids: list[UUID] = Field(min_length=1, max_length=50)


def shape_message(row: dict, viewer_id: str) -> dict:
    title = None
    if row.get("tmdb_id") is not None:
        title = {
            "media_type": row["media_type"], "id": row["tmdb_id"], "name": row["title_name"],
            "poster_path": row["poster_path"], "release_date": row["release_date"],
            "episode": None if row.get("season_number") is None else {
                "season_number": row["season_number"], "episode_number": row["episode_number"],
                "name": row["episode_name"],
            },
        }
    return {
        "id": str(row["id"]),
        "sender_id": str(row["sender_id"]),
        "from_me": str(row["sender_id"]) == viewer_id,
        "body": row["body"],
        "title": title,
        "created_at": row["created_at"],
        "read_at": row["read_at"],
    }


def shape_friend(row: dict) -> dict:
    return {"id": str(row["friend_id"]), "display_name": row["display_name"], "handle": row["handle"],
            "has_picture": bool(row.get("has_picture"))}


def _episode_name(tmdb_id: int, season_number: int, episode_number: int) -> str | None:
    try:
        season = tmdb_get(f"/tv/{tmdb_id}/season/{season_number}")
    except APIError as exc:
        if exc.status_code == 404:
            raise APIError(404, "episode_not_found", "This episode could not be found.") from exc
        raise
    episodes = season.get("episodes") if isinstance(season, dict) else None
    for episode in episodes if isinstance(episodes, list) else []:
        if isinstance(episode, dict) and episode.get("episode_number") == episode_number:
            name = episode.get("name")
            return name.replace("\x00", "").strip()[:200] or None if isinstance(name, str) else None
    raise APIError(404, "episode_not_found", "This episode could not be found.")


class PostgresMessageStore:
    def __init__(self, database_url: str) -> None:
        self.database_url = database_url

    def unread_count(self, user_id: str) -> int:
        with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
            return conn.execute("""
                select count(*) as unread from public.messages m
                where m.recipient_id = %s and m.read_at is null
            """, (user_id,)).fetchone()["unread"]

    def conversations(self, user_id: str, limit: int, offset: int) -> list[dict]:
        with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
            return conn.execute(f"""
                with mine as (
                    select m.*, case when m.sender_id = %(me)s then m.recipient_id else m.sender_id end as friend_id
                    from public.messages m where %(me)s in (m.sender_id, m.recipient_id)
                ), latest as (
                    select distinct on (friend_id) * from mine order by friend_id, created_at desc, id desc
                )
                select {_MESSAGE_COLUMNS.replace('m.', 'latest.')}, latest.friend_id,
                    friend.display_name, friend.handle,
                    (to_jsonb(friend)->>'picture_jpeg') is not null as has_picture,
                    (select count(*) from mine u where u.friend_id = latest.friend_id
                        and u.recipient_id = %(me)s and u.read_at is null)::int as unread_count,
                    {_MUTUAL.replace('%(friend)s', 'latest.friend_id')} as can_message
                from latest join public.profiles friend on friend.user_id = latest.friend_id
                order by latest.created_at desc, latest.id desc
                limit %(limit)s offset %(offset)s
            """, {"me": user_id, "limit": limit, "offset": offset}).fetchall()

    def friend(self, user_id: str, friend_id: UUID) -> dict | None:
        with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
            return conn.execute(f"""
                select friend.user_id as friend_id, friend.display_name, friend.handle,
                    (to_jsonb(friend)->>'picture_jpeg') is not null as has_picture,
                    {_MUTUAL} as can_message
                from public.profiles friend where friend.user_id = %(friend)s and friend.setup_complete
            """, {"friend": friend_id}).fetchone()

    def thread(self, user_id: str, friend_id: UUID, limit: int,
               before: AwareDatetime | None, before_id: UUID | None) -> list[dict]:
        with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
            return conn.execute(f"""
                select {_MESSAGE_COLUMNS} from public.messages m
                where least(m.sender_id, m.recipient_id) = least(%(me)s::uuid, %(friend)s::uuid)
                  and greatest(m.sender_id, m.recipient_id) = greatest(%(me)s::uuid, %(friend)s::uuid)
                  and (%(before)s::timestamptz is null or (m.created_at, m.id) < (%(before)s::timestamptz, %(before_id)s::uuid))
                order by m.created_at desc, m.id desc limit %(limit)s
            """, {"me": user_id, "friend": friend_id, "before": before, "before_id": before_id,
                  "limit": limit}).fetchall()

    def send(self, user_id: str, friend_id: UUID, body: str | None, title: dict | None) -> dict:
        title = title or {}
        try:
            with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
                return conn.execute(f"""
                    insert into public.messages as m (sender_id, recipient_id, body, media_type, tmdb_id, title_name,
                        poster_path, release_date, season_number, episode_number, episode_name)
                    values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    returning {_MESSAGE_COLUMNS}
                """, (user_id, friend_id, body, title.get("media_type"), title.get("tmdb_id"), title.get("name"),
                      title.get("poster_path"), title.get("release_date"), title.get("season_number"),
                      title.get("episode_number"), title.get("episode_name"))).fetchone()
        except errors.InsufficientPrivilege as exc:
            raise APIError(403, "message_friend_required",
                           "You can only message people who follow you back.") from exc
        except errors.RaiseException as exc:
            if exc.diag.constraint_name != "message_recipient_rate":
                raise
            raise APIError(429, "message_rate_limited",
                           "You've sent a lot of messages to this friend. Try again in a few minutes.") from exc

    def mark_read(self, user_id: str, friend_id: UUID, message_ids: list[UUID]) -> int:
        with user_connection(self.database_url, user_id) as conn:
            return conn.execute("""
                update public.messages set read_at = now()
                where recipient_id = %s and sender_id = %s and read_at is null and id = any(%s::uuid[])
            """, (user_id, friend_id, message_ids)).rowcount


def message_store(settings: Settings = Depends(get_settings)) -> PostgresMessageStore:
    if not settings.database_url:
        raise APIError(503, "messages_unavailable", "Messages are not configured.")
    return PostgresMessageStore(settings.database_url)


def _other_person(user: AuthenticatedUser, friend_id: UUID) -> None:
    if str(friend_id) == user.id:
        raise APIError(422, "cannot_message_self", "Choose someone other than yourself.")


@router.get("/api/me/messages/unread")
def unread_messages(user: AuthenticatedUser = Depends(current_user),
                    store: PostgresMessageStore = Depends(message_store)) -> dict:
    return {"count": store.unread_count(user.id)}


@router.get("/api/me/conversations")
def list_conversations(user: AuthenticatedUser = Depends(current_user),
                       store: PostgresMessageStore = Depends(message_store),
                       limit: int = Query(default=30, ge=1, le=50),
                       offset: int = Query(default=0, ge=0, le=100000)) -> dict:
    rows = store.conversations(user.id, limit + 1, offset)
    items = [{"friend": shape_friend(row), "last_message": shape_message(row, user.id),
              "unread_count": row["unread_count"], "can_message": row["can_message"]} for row in rows[:limit]]
    return {"items": items, "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/api/me/conversations/{friend_id}/messages")
def conversation_messages(friend_id: UUID, user: AuthenticatedUser = Depends(current_user),
                          store: PostgresMessageStore = Depends(message_store),
                          limit: int = Query(default=30, ge=1, le=50),
                          before: AwareDatetime | None = None, before_id: UUID | None = None) -> dict:
    _other_person(user, friend_id)
    if (before is None) != (before_id is None):
        raise APIError(422, "invalid_message_cursor", "Both message cursor fields are required.")
    friend = store.friend(user.id, friend_id)
    if friend is None:
        raise APIError(404, "conversation_not_found", "This conversation isn't available.")
    rows = store.thread(user.id, friend_id, limit + 1, before, before_id)
    if not rows and not friend["can_message"] and before is None:
        raise APIError(404, "conversation_not_found", "This conversation isn't available.")
    items = [shape_message(row, user.id) for row in rows[:limit]]
    cursor = {"before": rows[limit - 1]["created_at"], "before_id": str(rows[limit - 1]["id"])} if len(rows) > limit else None
    return {"friend": shape_friend(friend), "can_message": friend["can_message"], "items": items, "next_cursor": cursor}


@router.post("/api/me/conversations/{friend_id}/messages", status_code=201)
def send_message(friend_id: UUID, body: MessageInput, user: AuthenticatedUser = Depends(current_user),
                 store: PostgresMessageStore = Depends(message_store)) -> dict:
    _other_person(user, friend_id)
    title = None
    if body.title:
        snapshot = _title_snapshot(body.title.media_type, body.title.tmdb_id)
        title = {"media_type": body.title.media_type, "tmdb_id": body.title.tmdb_id, "name": snapshot["name"],
                 "poster_path": snapshot["poster_path"], "release_date": snapshot["release_date"],
                 "season_number": body.title.season_number, "episode_number": body.title.episode_number,
                 "episode_name": None}
        if body.title.season_number is not None:
            title["episode_name"] = _episode_name(body.title.tmdb_id, body.title.season_number,
                                                  body.title.episode_number)
    return shape_message(store.send(user.id, friend_id, body.body, title), user.id)


@router.post("/api/me/conversations/{friend_id}/read", status_code=204)
def mark_conversation_read(friend_id: UUID, body: ReadMessagesInput, user: AuthenticatedUser = Depends(current_user),
                           store: PostgresMessageStore = Depends(message_store)) -> Response:
    _other_person(user, friend_id)
    store.mark_read(user.id, friend_id, body.message_ids)
    return Response(status_code=204)
