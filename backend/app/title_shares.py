"""Public title previews and private title sharing between approved mutual follows."""

from html import escape
import re
from typing import Annotated
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Response
from fastapi.responses import HTMLResponse
from psycopg import errors
from psycopg.rows import dict_row
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from app.accounts import current_user
from app.auth import AuthenticatedUser
from app.catalog import MediaType, tmdb_get
from app.db import user_connection
from app.errors import APIError
from app.settings import Settings, get_settings

router = APIRouter()
TitleId = Annotated[int, Path(ge=1, le=2147483647)]
_PROFILE_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE | re.ASCII)
_POSTER_PATH = re.compile(r"/[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)", re.IGNORECASE)
_MUTUAL_FRIENDS = """
    from public.follows outgoing
    join public.follows incoming on incoming.follower_id = outgoing.followee_id
        and incoming.followee_id = outgoing.follower_id and incoming.status = 'following'
    join public.profiles friend on friend.user_id = outgoing.followee_id and friend.setup_complete
    join public.profiles sender on sender.user_id = outgoing.follower_id and sender.setup_complete
    where outgoing.follower_id = %s and outgoing.status = 'following'
"""


class ShareInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    recipient_ids: list[UUID] = Field(min_length=1, max_length=10)
    note: str | None = Field(default=None, max_length=280)

    @field_validator("note")
    @classmethod
    def clean_note(cls, value: str | None) -> str | None:
        if value and "\x00" in value:
            raise ValueError("Enter a note without null characters.")
        return (value.strip() or None) if value else None


def _title_snapshot(media_type: MediaType, tmdb_id: int) -> dict:
    try:
        title = tmdb_get(f"/{media_type}/{tmdb_id}")
    except APIError as exc:
        if exc.status_code == 404:
            raise APIError(404, "title_not_found", "This title could not be found.") from exc
        raise
    name = title.get("title" if media_type == "movie" else "name")
    name = name.replace("\x00", "").strip()[:200].rstrip() if isinstance(name, str) else ""
    if title.get("id") != tmdb_id or not name:
        raise APIError(502, "catalog_upstream_error", "The title could not be verified. Try again.")
    poster = title.get("poster_path")
    release_date = title.get("release_date" if media_type == "movie" else "first_air_date")
    overview = title.get("overview")
    return {
        "name": name,
        "poster_path": poster if isinstance(poster, str) and _POSTER_PATH.fullmatch(poster) else None,
        "release_date": release_date if isinstance(release_date, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", release_date) else None,
        "overview": overview[:500].strip() if isinstance(overview, str) else "",
    }


class PostgresShareStore:
    def __init__(self, database_url: str) -> None:
        self.database_url = database_url

    def friends(self, user_id: str, limit: int, offset: int) -> list[dict]:
        with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
            return conn.execute("select friend.user_id, friend.display_name, friend.handle " + _MUTUAL_FRIENDS + """
                order by lower(friend.display_name), friend.user_id limit %s offset %s
            """, (user_id, limit, offset)).fetchall()

    def send(self, user_id: str, recipients: list[UUID], media_type: MediaType, tmdb_id: int,
             title: dict, note: str | None) -> int:
        try:
            with user_connection(self.database_url, user_id) as conn:
                friends = conn.execute("select friend.user_id " + _MUTUAL_FRIENDS +
                                       " and friend.user_id = any(%s::uuid[])", (user_id, recipients)).fetchall()
                if len(friends) != len(recipients):
                    raise APIError(403, "share_friend_required", "You can only send titles to people you mutually follow.")
                return conn.execute("""
                    insert into public.title_shares
                        (sender_id, recipient_id, media_type, tmdb_id, title_name, poster_path, release_date, note)
                    select %s, recipient, %s, %s, %s, %s, %s, %s
                    from unnest(%s::uuid[]) as recipient order by recipient
                    on conflict do nothing
                """, (user_id, media_type, tmdb_id, title["name"], title["poster_path"],
                      title["release_date"], note, recipients)).rowcount
        except errors.InsufficientPrivilege as exc:
            raise APIError(403, "share_friend_required", "You can only send titles to people you mutually follow.") from exc
        except errors.RaiseException as exc:
            if exc.diag.constraint_name != "title_share_recipient_rate":
                raise
            raise APIError(429, "share_recipient_limit", "A selected friend has reached your hourly send limit. Try again later.") from exc

    def inbox(self, user_id: str, limit: int, unseen_only: bool,
              before: AwareDatetime | None, before_id: UUID | None) -> tuple[list[dict], int]:
        with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
            items = conn.execute("""
                select s.id, s.media_type, s.tmdb_id, s.title_name, s.poster_path, s.release_date,
                       s.note, s.created_at, s.seen_at, s.sender_id, p.display_name as sender_name
                from public.title_shares s join public.profiles p on p.user_id = s.sender_id
                where s.recipient_id = %s and (not %s or s.seen_at is null)
                  and (%s::timestamptz is null or (s.created_at, s.id) < (%s::timestamptz, %s::uuid))
                order by s.created_at desc, s.id desc limit %s
            """, (user_id, unseen_only, before, before, before_id, limit)).fetchall()
            count = conn.execute("""
                select count(*) as unseen_count from public.title_shares
                where recipient_id = %s and seen_at is null
            """, (user_id,)).fetchone()["unseen_count"]
            return items, count

    def mark_seen(self, user_id: str, share_id: UUID) -> None:
        with user_connection(self.database_url, user_id) as conn:
            updated = conn.execute("""
                update public.title_shares set seen_at = coalesce(seen_at, now())
                where recipient_id = %s and id = %s
            """, (user_id, share_id)).rowcount
            if not updated:
                raise APIError(404, "share_not_found", "This share is no longer in your inbox.")

    def dismiss(self, user_id: str, share_id: UUID) -> None:
        with user_connection(self.database_url, user_id) as conn:
            conn.execute("delete from public.title_shares where recipient_id = %s and id = %s", (user_id, share_id))


def share_store(settings: Settings = Depends(get_settings)) -> PostgresShareStore:
    if not settings.database_url:
        raise APIError(503, "shares_unavailable", "Title sharing is not configured.")
    return PostgresShareStore(settings.database_url)


@router.get("/api/me/share-friends")
def list_friends(user: AuthenticatedUser = Depends(current_user), store: PostgresShareStore = Depends(share_store),
                 limit: int = Query(default=50, ge=1, le=50), offset: int = Query(default=0, ge=0, le=2147483647)) -> dict:
    rows = store.friends(user.id, limit + 1, offset)
    return {"items": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.post("/api/titles/{media_type}/{tmdb_id}/shares", status_code=201)
def share_title(media_type: MediaType, tmdb_id: TitleId, body: ShareInput,
                user: AuthenticatedUser = Depends(current_user), store: PostgresShareStore = Depends(share_store)) -> dict:
    recipients = sorted(set(body.recipient_ids))
    if any(str(recipient) == user.id for recipient in recipients):
        raise APIError(422, "cannot_share_with_self", "Choose someone other than yourself.")
    title = _title_snapshot(media_type, tmdb_id)
    sent = store.send(user.id, recipients, media_type, tmdb_id, title, body.note)
    return {"sent": sent, "already_sent": len(recipients) - sent}


@router.get("/api/me/shares")
def list_shares(user: AuthenticatedUser = Depends(current_user), store: PostgresShareStore = Depends(share_store),
                limit: int = Query(default=30, ge=1, le=50), unseen_only: bool = False,
                before: AwareDatetime | None = None, before_id: UUID | None = None) -> dict:
    if (before is None) != (before_id is None):
        raise APIError(422, "invalid_share_cursor", "Both inbox cursor fields are required.")
    rows, unseen_count = store.inbox(user.id, limit + 1, unseen_only, before, before_id)
    items = rows[:limit]
    cursor = {"before": items[-1]["created_at"], "before_id": items[-1]["id"]} if len(rows) > limit else None
    return {"items": items, "unseen_count": unseen_count, "next_cursor": cursor}


@router.post("/api/me/shares/{share_id}/seen", status_code=204)
def mark_share_seen(share_id: UUID, user: AuthenticatedUser = Depends(current_user),
                    store: PostgresShareStore = Depends(share_store)) -> Response:
    store.mark_seen(user.id, share_id)
    return Response(status_code=204)


@router.delete("/api/me/shares/{share_id}", status_code=204)
def dismiss_share(share_id: UUID, user: AuthenticatedUser = Depends(current_user),
                  store: PostgresShareStore = Depends(share_store)) -> Response:
    store.dismiss(user.id, share_id)
    return Response(status_code=204)


@router.get("/s/{media_type}/{tmdb_id}", response_class=HTMLResponse)
def public_share(media_type: MediaType, tmdb_id: TitleId, settings: Settings = Depends(get_settings),
                 profile: str | None = None) -> HTMLResponse:
    # The first configured frontend origin is canonical, including when several hosts can use the API.
    origin = next(iter(settings.cors_origins), "")
    url = urlsplit(origin)
    if (not url.hostname or url.username or url.password or url.path not in ("", "/") or url.query or url.fragment
            or (url.scheme != "https" and not (url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}))):
        raise APIError(503, "share_preview_unavailable", "The share preview is not configured.")
    title = _title_snapshot(media_type, tmdb_id)
    # The profile is a navigation hint. The profile route still checks viewer permissions.
    profile_query = f"?profile={profile.lower()}" if profile and _PROFILE_ID.fullmatch(profile) else ""
    destination = escape(f"{origin.rstrip('/')}/#/title/{media_type}/{tmdb_id}{profile_query}", quote=True)
    name = escape(title["name"], quote=True)
    overview = escape(title["overview"] or f"View {title['name']} on OdinStream.", quote=True)
    poster = title["poster_path"]
    image_tag = f'<meta property="og:image" content="https://image.tmdb.org/t/p/w500{poster}">' if poster else ""
    return HTMLResponse(f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>{name} · OdinStream</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta property="og:site_name" content="OdinStream"><meta property="og:type" content="website">
<meta property="og:title" content="{name}"><meta property="og:description" content="{overview}">
<meta name="twitter:card" content="{'summary_large_image' if poster else 'summary'}">{image_tag}
<meta http-equiv="refresh" content="0;url={destination}">
</head><body><main><h1>{name}</h1><p><a href="{destination}">Open in OdinStream</a></p></main></body></html>
""", headers={"Cache-Control": "public, max-age=3600", "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'"})
