"""Public profiles, ratings and reviews, and follow relationships."""

from __future__ import annotations

import base64
import logging
import re
from typing import Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Path, Query, Response
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.accounts import current_user
from app.auth import AuthenticatedUser
from app.catalog import tmdb_get, verified_season_episodes
from app.db import user_connection
from app.errors import APIError
from app.settings import Settings, get_settings

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["social"])
MediaType = Literal["movie", "tv"]
SafetyAction = Literal["block", "mute"]
HANDLE = re.compile(r"^[A-Za-z0-9_.]{3,30}$")
# Read optional picture metadata while the backend and database deploy separately.
POST_COLUMNS = """post.id, post.media_type, post.tmdb_id, post.title_name, post.poster_path,
    post.release_date, post.rating, post.review, post.spoiler, post.created_at, post.updated_at,
    post.season_number, post.episode_number, post.episode_name,
    author.user_id as author_id, author.display_name as author_name, author.handle as author_handle,
    (to_jsonb(author)->>'picture_jpeg') is not null as author_has_picture"""
PROFILE_COLUMNS = """profile.user_id, profile.display_name, profile.handle,
    (to_jsonb(profile)->>'picture_jpeg') is not null as has_picture,
    case when profile.visibility = 'private' and profile.user_id <> nullif(current_setting('app.user_id', true), '')::uuid
      and not exists(select 1 from public.follows f where f.follower_id = nullif(current_setting('app.user_id', true), '')::uuid and f.followee_id = profile.user_id and f.status = 'following')
      then '' else profile.bio end as bio, profile.visibility,
    profile.created_at, profile.updated_at,
    (profile.visibility = 'public' or profile.user_id = nullif(current_setting('app.user_id', true), '')::uuid
     or exists(select 1 from public.follows f where f.follower_id = nullif(current_setting('app.user_id', true), '')::uuid and f.followee_id = profile.user_id and f.status = 'following')) as can_view_posts,
    (select count(*) from public.posts p where p.user_id = profile.user_id)::int as post_count,
    (select count(*) from public.follows f where f.followee_id = profile.user_id and f.status = 'following')::int as follower_count,
    (select count(*) from public.follows f where f.follower_id = profile.user_id and f.status = 'following')::int as following_count,
    exists(select 1 from public.follows f
           where f.follower_id = %s and f.followee_id = profile.user_id and f.status = 'following') as viewer_follows,
    exists(select 1 from public.follows f where f.follower_id = nullif(current_setting('app.user_id', true), '')::uuid and f.followee_id = profile.user_id and f.status = 'requested') as viewer_requested,
    exists(select 1 from public.follows f where f.follower_id = profile.user_id and f.followee_id = nullif(current_setting('app.user_id', true), '')::uuid and f.status = 'following') as follows_viewer"""


class PostInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rating: float = Field(ge=0.5, le=5, strict=True)
    review: str | None = Field(default=None, max_length=2000)
    spoiler: bool = Field(default=False, strict=True)

    @field_validator("rating")
    @classmethod
    def half_stars(cls, value: float) -> float:
        if value * 2 != int(value * 2):
            raise ValueError("Ratings must use half-star steps.")
        return value


class ProfileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str = Field(min_length=1, max_length=60)
    handle: str = Field(min_length=3, max_length=30)
    bio: str = Field(default="", max_length=280)


class ProfilePictureInput(BaseModel):
    jpeg: str = Field(max_length=60000)


def shape_post(row: dict) -> dict:
    post = {
        "id": str(row["id"]),
        "media_type": row["media_type"],
        "tmdb_id": row["tmdb_id"],
        "title_name": row["title_name"],
        "poster_path": row["poster_path"],
        "release_date": row["release_date"],
        "rating": float(row["rating"]),
        "review": row["review"],
        "spoiler": bool(row.get("spoiler")) and bool(row["review"]),
        "created_at": row["created_at"].isoformat(),
        "updated_at": row["updated_at"].isoformat(),
        "author": {
            "id": str(row["author_id"]),
            "display_name": row["author_name"],
            "handle": row["author_handle"],
            "has_picture": row.get("author_has_picture", False),
        },
    }
    if row.get("episode_number") is not None:
        post["episode"] = {
            "season_number": row["season_number"],
            "episode_number": row["episode_number"],
            "name": row["episode_name"],
        }
    return post


def shape_profile(row: dict) -> dict:
    return {
        "id": str(row["user_id"]),
        "display_name": row["display_name"],
        "handle": row["handle"],
        "bio": row["bio"],
        "has_picture": row.get("has_picture", False),
        "post_count": row["post_count"] if row["can_view_posts"] else 0,
        "follower_count": row["follower_count"] if row["can_view_posts"] else 0,
        "following_count": row["following_count"] if row["can_view_posts"] else 0,
        "can_view_posts": row["can_view_posts"],
        "viewer_follows": row["viewer_follows"],
        "visibility": row["visibility"],
        "viewer_requested": row["viewer_requested"],
        "follows_viewer": bool(row.get("follows_viewer")),
    }


class PostgresSocialStore:
    def __init__(self, database_url: str) -> None:
        self.database_url = database_url

    def _run(self, user_id: str, query: str, params: tuple, *, many: bool = False, hide_muted_posts: bool = False,
             conflict: tuple[int, str, str] | None = None):
        try:
            with user_connection(self.database_url, user_id, row_factory=dict_row) as conn:
                if hide_muted_posts:
                    conn.execute("select set_config('app.hide_muted_posts', 'true', true)")
                cursor = conn.execute(query, params)
                return cursor.fetchall() if many else cursor.fetchone()
        except psycopg.errors.UniqueViolation as exc:
            status, error, message = conflict or (409, "duplicate_entry", "That entry already exists.")
            raise APIError(status, error, message) from exc
        except psycopg.Error as exc:
            logger.exception("Social database query failed")
            raise APIError(503, "social_unavailable", "Ratings and reviews are unavailable right now. Try again.") from exc

    def feed(self, user_id: str, scope: str, limit: int, offset: int) -> list[dict]:
        rows = self._run(user_id, f"""
            select {POST_COLUMNS}, votes.upvote_count, votes.viewer_upvoted
            from public.posts post
            join public.profiles author on author.user_id = post.user_id
            cross join lateral (
                select count(*) as upvote_count,
                    coalesce(bool_or(voter_id = %s), false) as viewer_upvoted
                from public.post_upvotes where post_id = post.id
            ) votes
            where (%s = 'public' and author.visibility = 'public')
               or (%s = 'following' and (post.user_id = %s
                 or post.user_id in (select f.followee_id from public.follows f where f.follower_id = %s and f.status = 'following')))
            order by post.created_at desc, post.id desc
            limit %s offset %s""", (user_id, scope, scope, user_id, user_id, limit, offset),
            many=True, hide_muted_posts=True)
        return [
            {**shape_post(row), "upvote_count": row["upvote_count"], "viewer_upvoted": row["viewer_upvoted"]}
            for row in rows
        ]

    def set_upvote(self, user_id: str, post_id: UUID, upvoted: bool) -> dict:
        if upvoted:
            change_vote = """
                insert into public.post_upvotes (post_id, voter_id)
                select id, %s::uuid from visible on conflict do nothing
            """
        else:
            change_vote = """
                delete from public.post_upvotes vote using visible
                where vote.post_id = visible.id and vote.voter_id = %s
            """
        row = self._run(user_id, f"""
            with visible as (
                select post.id from public.posts post
                join public.profiles author on author.user_id = post.user_id
                where post.id = %s and author.visibility = 'public'
            ), changed as (
                {change_vote}
            )
            select id from visible
        """, (post_id, user_id), hide_muted_posts=True)
        if row is None:
            raise APIError(404, "post_not_found", "Post not found.")

        return self._run(user_id, """
            select count(*) as upvote_count,
                coalesce(bool_or(voter_id = %s), false) as viewer_upvoted
            from public.post_upvotes where post_id = %s
        """, (user_id, post_id), hide_muted_posts=True)

    def posts_for_title(self, user_id: str, media_type: str, tmdb_id: int, limit: int,
                        episode: tuple[int, int] | None = None) -> dict:
        scope = "post.season_number is null" if episode is None else (
            "post.season_number = %s and post.episode_number = %s"
        )
        rows = self._run(user_id, f"""
            with title_posts as (
                select {POST_COLUMNS},
                    exists(select 1 from public.follows f
                        where f.follower_id = %s and f.followee_id = post.user_id
                            and f.status = 'following') as viewer_follows
                from public.posts post
                join public.profiles author on author.user_id = post.user_id
                where post.media_type = %s and post.tmdb_id = %s and {scope}
            )
            select title_posts.*,
                count(*) filter (where viewer_follows) over () as following_count,
                avg(rating) filter (where viewer_follows) over () as following_average
            from title_posts
            order by (author_id = %s) desc, viewer_follows desc, created_at desc, id desc
            limit %s""", (user_id, media_type, tmdb_id, *(episode or ()), user_id, limit), many=True)
        average = rows[0]["following_average"] if rows else None
        return {
            "items": [{**shape_post(row), "viewer_follows": row["viewer_follows"]} for row in rows],
            "following": {
                "count": rows[0]["following_count"] if rows else 0,
                "average": float(average) if average is not None else None,
            },
        }

    def posts_by_author(self, user_id: str, profile_id: str, limit: int, offset: int) -> list[dict]:
        rows = self._run(user_id, f"""
            select {POST_COLUMNS}
            from public.posts post
            join public.profiles author on author.user_id = post.user_id
            where post.user_id = %s
            order by post.created_at desc, post.id desc
            limit %s offset %s""", (profile_id, limit, offset), many=True)
        return [shape_post(row) for row in rows]

    def own_ratings(self, user_id: str, limit: int) -> list[dict]:
        return self._run(user_id, """
            with opinions as (
                select distinct on (media_type,tmdb_id,priority,season_number,episode_number)
                       media_type,tmdb_id,title_name,rating,priority,updated_at,id,genre
                from (
                    select w.user_id,w.media_type,w.tmdb_id,m.name as title_name,w.rating/2 as rating,
                           1 as priority,w.season_number,w.episode_number,w.logged_at as updated_at,
                           w.watch_order, w.id, m.genre
                    from public.watch_events w
                    left join public.library_title_facts m using (user_id,media_type,tmdb_id)
                    where w.rating is not null
                    union all
                    select user_id,media_type,tmdb_id,title_name,rating,0,season_number,episode_number,
                           updated_at,0,id,null from public.posts where season_number is null
                    union all
                    select d.user_id,'tv',d.tmdb_id,m.name,d.rating/2,2,null,null,d.updated_at,0,null,m.genre
                    from public.show_ratings d left join public.library_title_facts m
                      on m.user_id=d.user_id and m.media_type='tv' and m.tmdb_id=d.tmdb_id
                ) sources where user_id = %s
                order by media_type,tmdb_id,priority,season_number,episode_number,watch_order desc
            ), title_scores as (
                select media_type,tmdb_id,max(title_name) as title_name, max(genre) as genre,
                       coalesce(max(rating) filter (where priority=2),
                                avg(rating) filter (where priority=1),avg(rating)) as rating,
                       max(updated_at) as updated_at,max(id::text) as id
                from opinions group by media_type,tmdb_id
            )
            select media_type, tmdb_id, title_name, rating, genre from title_scores
            order by updated_at desc, id desc limit %s
        """, (user_id, limit), many=True)

    def report(self, user_id: str, post_id: UUID) -> None:
        row = self._run(user_id, """
            with visible as (
                select id from public.posts where id = %s and user_id <> %s
            ), reported as (
                insert into public.post_reports (post_id, reporter_id)
                select id, %s::uuid from visible on conflict do nothing
            )
            select id from visible
        """, (post_id, user_id, user_id))
        if row is None:
            raise APIError(404, "post_not_found", "Post not found.")

    def create(self, user_id: str, media_type: str, tmdb_id: int, title: dict,
               rating: float, review: str | None, spoiler: bool = False, *, episode: dict | None = None) -> dict:
        target = "episode" if episode else "title"
        episode = episode or {}
        row = self._run(user_id, f"""
            with inserted as (
                insert into public.posts
                    (user_id, media_type, tmdb_id, title_name, poster_path, release_date, rating, review, spoiler,
                     season_number, episode_number, episode_name)
                values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                returning *
            )
            select {POST_COLUMNS}
            from inserted post
            join public.profiles author on author.user_id = post.user_id""",
            (user_id, media_type, tmdb_id, title["name"], title["poster_path"], title["release_date"],
             rating, review, spoiler, episode.get("season_number"), episode.get("episode_number"), episode.get("name")),
            conflict=(409, "duplicate_post", f"You already posted about this {target}. Edit that post instead."))
        if row is None:
            raise APIError(503, "social_unavailable", "Your post could not be saved. Try again.")
        return shape_post(row)

    def update(self, user_id: str, post_id: UUID, rating: float, review: str | None,
               spoiler: bool | None = None) -> dict:
        row = self._run(user_id, f"""
            with updated as (
                update public.posts
                set rating = %s, review = %s, spoiler = coalesce(%s, spoiler)
                where id = %s and user_id = %s
                returning *
            )
            select {POST_COLUMNS}
            from updated post
            join public.profiles author on author.user_id = post.user_id""",
            (rating, review, spoiler, post_id, user_id))
        if row is None:
            raise APIError(404, "post_not_found", "Post not found.")
        return shape_post(row)

    def delete(self, user_id: str, post_id: UUID) -> None:
        if self._run(user_id, "delete from public.posts where id = %s and user_id = %s returning id",
                     (post_id, user_id)) is None:
            raise APIError(404, "post_not_found", "Post not found.")

    def profile(self, viewer_id: str, profile_id: str) -> dict:
        row = self._run(viewer_id, f"select {PROFILE_COLUMNS} from public.profiles profile where profile.user_id = %s",
                        (viewer_id, profile_id))
        if row is None:
            raise APIError(404, "profile_not_found", "Profile not found.")
        return shape_profile(row)

    def profile_picture(self, viewer_id: str, profile_id: str) -> bytes | None:
        row = self._run(viewer_id, "select picture_jpeg from public.profiles where user_id = %s", (profile_id,))
        return row["picture_jpeg"] if row else None

    def update_profile_picture(self, user_id: str, picture: bytes) -> None:
        row = self._run(user_id, "update public.profiles set picture_jpeg = %s where user_id = %s returning user_id",
                        (picture, user_id))
        if not row:
            raise APIError(404, "profile_not_found", "Profile not found.")

    def profiles(self, viewer_id: str, limit: int) -> list[dict]:
        rows = self._run(viewer_id, f"""
            select {PROFILE_COLUMNS}
            from public.profiles profile
            where profile.user_id <> %s
            order by case when profile.visibility = 'public' then
              (select count(*) from public.follows f where f.followee_id = profile.user_id and f.status = 'following')
              else 0 end desc, profile.created_at asc, profile.user_id
            limit %s""", (viewer_id, viewer_id, limit), many=True)
        return [shape_profile(row) for row in rows]

    def search_profiles(self, viewer_id: str, query: str, limit: int) -> list[dict]:
        escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        contains, prefix = f"%{escaped}%", f"{escaped}%"
        rows = self._run(viewer_id, f"""
            select {PROFILE_COLUMNS}
            from public.profiles profile
            where profile.handle ilike %s escape '\\' or profile.display_name ilike %s escape '\\'
            order by lower(profile.handle) = lower(%s) desc,
              (profile.handle ilike %s escape '\\' or profile.display_name ilike %s escape '\\') desc,
              case when profile.visibility = 'public' then (select count(*) from public.follows f
                where f.followee_id = profile.user_id and f.status = 'following') else 0 end desc,
              lower(profile.display_name), profile.user_id
            limit %s""", (viewer_id, contains, contains, query, prefix, prefix, limit), many=True)
        return [shape_profile(row) for row in rows]

    def update_profile(self, user_id: str, display_name: str, handle: str, bio: str) -> dict:
        row = self._run(user_id, f"""
            with updated as (
                update public.profiles
                set display_name = %s, handle = %s, bio = %s
                where user_id = %s
                returning *
            )
            select {PROFILE_COLUMNS} from updated profile""",
            (display_name, handle, bio, user_id, user_id),
            conflict=(409, "duplicate_handle", "That handle is already taken."))
        if row is None:
            raise APIError(404, "profile_not_found", "Profile not found.")
        return shape_profile(row)

    def connections(self, user_id: str, profile_id: str, direction: Literal["followers", "following"],
                    limit: int, offset: int) -> list[dict]:
        target_column, account_column = (
            ("followee_id", "follower_id") if direction == "followers" else ("follower_id", "followee_id")
        )
        rows = self._run(user_id, f"""
            select target.visibility = 'public' or target.user_id = %s as allowed,
                   account.user_id::text as user_id, account.display_name, account.handle
            from public.profiles target
            left join lateral (
                select p.user_id, p.display_name, p.handle, f.created_at
                from public.follows f
                join public.profiles p on p.user_id = f.{account_column}
                where f.{target_column} = target.user_id and f.status = 'following'
                  and (target.visibility = 'public' or target.user_id = %s)
                order by f.created_at desc, p.user_id
                limit %s offset %s
            ) account on true
            where target.user_id = %s
            order by account.created_at desc, account.user_id""",
            (user_id, user_id, limit, offset, profile_id), many=True)
        if not rows:
            raise APIError(404, "profile_not_found", "Profile not found.")
        if not rows[0]["allowed"]:
            raise APIError(403, "profile_private", "This profile is private.")
        return [{"user_id": row["user_id"], "display_name": row["display_name"], "handle": row["handle"]}
                for row in rows if row["user_id"] is not None]

    def follow(self, user_id: str, profile_id: str) -> None:
        # Atomically verify profile existence and visibility in one statement to avoid TOCTOU races.
        row = self._run(
            user_id,
            """with target as (
                select user_id, visibility from public.profiles where user_id = %s
            ), inserted as (
                insert into public.follows (follower_id, followee_id, status)
                select %s, target.user_id,
                       case when target.visibility = 'private' then 'requested' else 'following' end
                from target
                on conflict do nothing
                returning follower_id
            )
            select user_id from target""",
            (profile_id, user_id),
        )
        if row is None:
            raise APIError(404, "profile_not_found", "Profile not found.")

    def unfollow(self, user_id: str, profile_id: str) -> None:
        self._run(user_id, "delete from public.follows where follower_id = %s and followee_id = %s returning follower_id",
                  (user_id, profile_id))

    def safety_list(self, user_id: str) -> list[dict]:
        return self._run(user_id, "select * from public.viewer_safety_list()", (), many=True)

    def set_safety(self, user_id: str, target_id: UUID, kind: SafetyAction) -> None:
        row = self._run(user_id, """
            with target as (select user_id from public.profiles where user_id = %s), saved as (
                insert into public.profile_safety (viewer_id, target_id, kind)
                select %s::uuid, user_id, %s from target on conflict do nothing
            )
            select user_id from target
            union all select target_id from public.profile_safety where viewer_id = %s and target_id = %s and kind = %s
            limit 1
        """, (target_id, user_id, kind, user_id, target_id, kind))
        if row is None:
            raise APIError(404, "profile_not_found", "Profile not found.")

    def remove_safety(self, user_id: str, target_id: UUID, kind: SafetyAction) -> None:
        self._run(user_id, """delete from public.profile_safety
            where viewer_id = %s and target_id = %s and kind = %s returning target_id
        """, (user_id, target_id, kind))

    def set_visibility(self, user_id: str, visibility: str) -> dict:
        self._run(user_id, "update public.profiles set visibility = %s where user_id = %s returning user_id",
                  (visibility, user_id))
        return self.profile(user_id, user_id)

    def requests(self, user_id: str, limit: int, offset: int) -> list[dict]:
        rows = self._run(user_id, """select f.follower_id, p.display_name, p.handle, f.created_at
            from public.follows f join public.profiles p on p.user_id = f.follower_id
            where f.followee_id = %s and f.status = 'requested' order by f.created_at, f.follower_id
            limit %s offset %s""",
            (user_id, limit, offset), many=True)
        return [{"user_id": str(r["follower_id"]), "display_name": r["display_name"],
                 "handle": r["handle"], "created_at": r["created_at"].isoformat()} for r in rows]

    def resolve_request(self, user_id: str, requester_id: str, approve: bool) -> None:
        if approve:
            row = self._run(user_id, """update public.follows set status = 'following'
                where follower_id = %s and followee_id = %s and status = 'requested' returning follower_id""",
                (requester_id, user_id))
        else:
            row = self._run(user_id, """delete from public.follows
                where follower_id = %s and followee_id = %s and status = 'requested' returning follower_id""",
                (requester_id, user_id))
        if row is None:
            raise APIError(404, "request_not_found", "Follow request not found.")

    def remove_follower(self, user_id: str, follower_id: str) -> None:
        self._run(user_id, "delete from public.follows where follower_id = %s and followee_id = %s returning follower_id",
                  (follower_id, user_id))


def social_store(settings: Settings = Depends(get_settings)) -> PostgresSocialStore:
    if not settings.database_url:
        raise APIError(503, "social_unavailable", "Ratings and reviews are not configured.")
    return PostgresSocialStore(settings.database_url)


@router.get("/feed")
def read_feed(scope: Literal["public", "following"] = Query(default="public"),
              limit: int = Query(default=30, ge=1, le=50),
              offset: int = Query(default=0, ge=0),
              user: AuthenticatedUser = Depends(current_user),
              store: PostgresSocialStore = Depends(social_store)) -> dict:
    rows = store.feed(user.id, scope, limit + 1, offset)
    return {"items": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/me/profile-safety")
def read_safety(user: AuthenticatedUser = Depends(current_user),
                store: PostgresSocialStore = Depends(social_store)) -> dict:
    return {"items": store.safety_list(user.id)}


@router.put("/me/profile-safety/{target_id}/{kind}", status_code=204)
def add_safety(target_id: UUID, kind: SafetyAction, user: AuthenticatedUser = Depends(current_user),
               store: PostgresSocialStore = Depends(social_store)) -> Response:
    if str(target_id) == user.id:
        raise APIError(422, "invalid_profile_safety_target", "Choose another profile.")
    store.set_safety(user.id, target_id, kind)
    return Response(status_code=204)


@router.delete("/me/profile-safety/{target_id}/{kind}", status_code=204)
def delete_safety(target_id: UUID, kind: SafetyAction, user: AuthenticatedUser = Depends(current_user),
                  store: PostgresSocialStore = Depends(social_store)) -> Response:
    store.remove_safety(user.id, target_id, kind)
    return Response(status_code=204)


@router.get("/profiles")
def read_profiles(limit: int = Query(default=5, ge=1, le=20),
                  q: str | None = Query(default=None, max_length=100),
                  user: AuthenticatedUser = Depends(current_user),
                  store: PostgresSocialStore = Depends(social_store)) -> dict:
    query = " ".join((q or "").split()).lstrip("@")[:50]
    if query:
        return {"items": store.search_profiles(user.id, query, limit)}
    return {"items": store.profiles(user.id, limit)}


@router.get("/profiles/{profile_id}")
def read_profile(profile_id: UUID, user: AuthenticatedUser = Depends(current_user),
                 store: PostgresSocialStore = Depends(social_store)) -> dict:
    return store.profile(user.id, str(profile_id))


@router.get("/profiles/{profile_id}/picture")
def read_profile_picture(profile_id: UUID, user: AuthenticatedUser = Depends(current_user),
                         store: PostgresSocialStore = Depends(social_store)):
    picture = store.profile_picture(user.id, str(profile_id))
    if not picture:
        raise APIError(404, "picture_not_found", "Profile picture not found.")
    return {"jpeg": base64.b64encode(picture).decode("ascii")}


@router.put("/me/profile/picture", status_code=204)
def upload_profile_picture(body: ProfilePictureInput, user: AuthenticatedUser = Depends(current_user),
                           store: PostgresSocialStore = Depends(social_store)):
    # Only this endpoint needs the JPEG codec and its array dependency. Keep
    # them out of the catalog and account startup path on a cold server.
    from simplejpeg import decode_jpeg, decode_jpeg_header, encode_jpeg

    try:
        uploaded = base64.b64decode(body.jpeg, validate=True)
        height, width, _, _ = decode_jpeg_header(uploaded, strict=True)
        if not 1 <= width == height <= 192:
            raise ValueError("Expected a square JPEG up to 192 pixels.")
        # Decode only after bounding dimensions. The output contains pixels,
        # never the original file's EXIF, comments, profiles or trailing data.
        pixels = decode_jpeg(uploaded, colorspace="RGB", strict=True)
        picture = encode_jpeg(pixels, quality=85, colorspace="RGB", colorsubsampling="420")
    except (ValueError, OSError) as exc:
        raise APIError(422, "invalid_picture", "Choose a valid profile picture.") from exc
    if len(picture) > 45000:
        raise APIError(422, "invalid_picture", "Choose a smaller profile picture.")
    store.update_profile_picture(user.id, picture)
    return Response(status_code=204)


@router.get("/profiles/{profile_id}/posts")
def read_profile_posts(profile_id: UUID, limit: int = Query(default=30, ge=1, le=50),
                       offset: int = Query(default=0, ge=0),
                       user: AuthenticatedUser = Depends(current_user),
                       store: PostgresSocialStore = Depends(social_store)) -> dict:
    profile = store.profile(user.id, str(profile_id))
    if profile.get("visibility") == "private" and str(profile_id) != user.id and not profile["viewer_follows"]:
        raise APIError(403, "profile_private", "This profile is private.")
    rows = store.posts_by_author(user.id, str(profile_id), limit + 1, offset)
    return {"items": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/profiles/{profile_id}/connections/{direction}")
def read_profile_connections(profile_id: UUID, direction: Literal["followers", "following"],
                             limit: int = Query(default=30, ge=1, le=50), offset: int = Query(default=0, ge=0),
                             user: AuthenticatedUser = Depends(current_user),
                             store: PostgresSocialStore = Depends(social_store)) -> dict:
    rows = store.connections(user.id, str(profile_id), direction, limit + 1, offset)
    return {"items": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/me/profile")
def read_own_profile(user: AuthenticatedUser = Depends(current_user),
                     store: PostgresSocialStore = Depends(social_store)) -> dict:
    return store.profile(user.id, user.id)


@router.patch("/me/profile")
def update_own_profile(body: ProfileInput, user: AuthenticatedUser = Depends(current_user),
                       store: PostgresSocialStore = Depends(social_store)) -> dict:
    display_name = body.display_name.strip()
    handle = body.handle.strip()
    if not display_name:
        raise APIError(422, "invalid_profile", "Enter a display name.")
    if not HANDLE.fullmatch(handle):
        raise APIError(422, "invalid_profile",
                       "Usernames use 3-30 letters, numbers, dots or underscores.")
    return store.update_profile(user.id, display_name, handle, body.bio.strip())


class VisibilityInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    visibility: Literal["public", "private"]


@router.patch("/me/profile/visibility")
def change_visibility(body: VisibilityInput, user: AuthenticatedUser = Depends(current_user),
                      store: PostgresSocialStore = Depends(social_store)) -> dict:
    return store.set_visibility(user.id, body.visibility)


@router.get("/me/follow-requests")
def list_follow_requests(limit: int = Query(default=20, ge=1, le=50), offset: int = Query(default=0, ge=0),
                         user: AuthenticatedUser = Depends(current_user),
                         store: PostgresSocialStore = Depends(social_store)) -> dict:
    rows = store.requests(user.id, limit + 1, offset)
    return {"items": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.post("/me/follow-requests/{requester_id}/approve", status_code=204)
def approve_follow_request(requester_id: UUID, user: AuthenticatedUser = Depends(current_user),
                           store: PostgresSocialStore = Depends(social_store)) -> Response:
    store.resolve_request(user.id, str(requester_id), True)
    return Response(status_code=204)


@router.post("/me/follow-requests/{requester_id}/decline", status_code=204)
def decline_follow_request(requester_id: UUID, user: AuthenticatedUser = Depends(current_user),
                           store: PostgresSocialStore = Depends(social_store)) -> Response:
    store.resolve_request(user.id, str(requester_id), False)
    return Response(status_code=204)


@router.delete("/me/followers/{follower_id}", status_code=204)
def remove_follower(follower_id: UUID, user: AuthenticatedUser = Depends(current_user),
                    store: PostgresSocialStore = Depends(social_store)) -> Response:
    store.remove_follower(user.id, str(follower_id))
    return Response(status_code=204)


@router.put("/profiles/{profile_id}/follow", status_code=204)
def follow_profile(profile_id: UUID, user: AuthenticatedUser = Depends(current_user),
                   store: PostgresSocialStore = Depends(social_store)) -> Response:
    if str(profile_id) == user.id:
        raise APIError(422, "cannot_follow_self", "You cannot follow your own account.")
    store.follow(user.id, str(profile_id))
    return Response(status_code=204)


@router.delete("/profiles/{profile_id}/follow", status_code=204)
def unfollow_profile(profile_id: UUID, user: AuthenticatedUser = Depends(current_user),
                     store: PostgresSocialStore = Depends(social_store)) -> Response:
    store.unfollow(user.id, str(profile_id))
    return Response(status_code=204)


@router.get("/titles/{media_type}/{tmdb_id}/posts")
def read_title_posts(media_type: MediaType, tmdb_id: int,
                     user: AuthenticatedUser = Depends(current_user),
                     store: PostgresSocialStore = Depends(social_store)) -> dict:
    if tmdb_id <= 0:
        raise APIError(422, "invalid_title", "Title IDs must be positive.")
    return store.posts_for_title(user.id, media_type, tmdb_id, 30)


def verified_title_snapshot(media_type: MediaType, tmdb_id: int) -> dict:
    if tmdb_id <= 0:
        raise APIError(422, "invalid_title", "Title IDs must be positive.")
    try:
        title = tmdb_get(f"/{media_type}/{tmdb_id}")
    except APIError as exc:
        if exc.status_code == 404:
            raise APIError(404, "title_not_found", "This title does not exist for the selected media type.") from exc
        raise
    if title.get("id") != tmdb_id:
        raise APIError(502, "catalog_upstream_error", "The title could not be verified. Try again.")
    snapshot = {
        "name": title.get("title") if media_type == "movie" else title.get("name"),
        "poster_path": title.get("poster_path"),
        "release_date": title.get("release_date") if media_type == "movie" else title.get("first_air_date"),
    }
    if not snapshot["name"]:
        raise APIError(502, "catalog_upstream_error", "The title could not be read. Try again.")
    return snapshot


@router.post("/titles/{media_type}/{tmdb_id}/posts", status_code=201)
def create_post(media_type: MediaType, tmdb_id: int, body: PostInput,
                user: AuthenticatedUser = Depends(current_user),
                store: PostgresSocialStore = Depends(social_store)) -> dict:
    snapshot = verified_title_snapshot(media_type, tmdb_id)
    review = body.review.strip() if body.review else None
    return store.create(user.id, media_type, tmdb_id, snapshot, body.rating, review or None,
                        spoiler=body.spoiler and bool(review))


@router.get("/titles/tv/{tmdb_id}/seasons/{season}/episodes/{episode}/posts")
def read_episode_posts(tmdb_id: int, season: int = Path(ge=0, le=2**31 - 1),
                       episode: int = Path(gt=0, le=2**31 - 1),
                       user: AuthenticatedUser = Depends(current_user),
                       store: PostgresSocialStore = Depends(social_store)) -> dict:
    if tmdb_id <= 0:
        raise APIError(422, "invalid_title", "Title IDs must be positive.")
    return store.posts_for_title(user.id, "tv", tmdb_id, 30, (season, episode))


@router.post("/titles/tv/{tmdb_id}/seasons/{season}/episodes/{episode}/posts", status_code=201)
def create_episode_post(tmdb_id: int, body: PostInput, season: int = Path(ge=0, le=2**31 - 1),
                        episode: int = Path(gt=0, le=2**31 - 1),
                        user: AuthenticatedUser = Depends(current_user),
                        store: PostgresSocialStore = Depends(social_store)) -> dict:
    snapshot = verified_title_snapshot("tv", tmdb_id)
    try:
        data = tmdb_get(f"/tv/{tmdb_id}/season/{season}")
    except APIError as exc:
        if exc.status_code == 404:
            raise APIError(404, "episode_not_found", "This episode could not be found.") from exc
        raise
    matched = next((item for item in verified_season_episodes(data, season) if item["episode_number"] == episode), None)
    if matched is None:
        raise APIError(404, "episode_not_found", "This episode could not be found.")
    name = matched.get("name")
    episode_name = (name.strip() or None) if isinstance(name, str) else None
    review = (body.review or "").strip() or None
    return store.create(user.id, "tv", tmdb_id, snapshot, body.rating, review,
                        spoiler=body.spoiler and bool(review),
                        episode={"season_number": season, "episode_number": episode,
                                 "name": episode_name})


@router.patch("/posts/{post_id}")
def update_post(post_id: UUID, body: PostInput, user: AuthenticatedUser = Depends(current_user),
                store: PostgresSocialStore = Depends(social_store)) -> dict:
    review = (body.review or "").strip() or None
    spoiler = body.spoiler if "spoiler" in body.model_fields_set else None
    return store.update(user.id, post_id, body.rating, review, spoiler=spoiler if review else False)


@router.put("/posts/{post_id}/upvote")
def upvote_post(post_id: UUID, user: AuthenticatedUser = Depends(current_user),
                store: PostgresSocialStore = Depends(social_store)) -> dict:
    return store.set_upvote(user.id, post_id, True)


@router.delete("/posts/{post_id}/upvote")
def remove_post_upvote(post_id: UUID, user: AuthenticatedUser = Depends(current_user),
                       store: PostgresSocialStore = Depends(social_store)) -> dict:
    return store.set_upvote(user.id, post_id, False)


@router.put("/posts/{post_id}/report", status_code=204)
def report_post(post_id: UUID, user: AuthenticatedUser = Depends(current_user),
                store: PostgresSocialStore = Depends(social_store)) -> Response:
    store.report(user.id, post_id)
    return Response(status_code=204)


@router.delete("/posts/{post_id}", status_code=204)
def delete_post(post_id: UUID, user: AuthenticatedUser = Depends(current_user),
                store: PostgresSocialStore = Depends(social_store)) -> Response:
    store.delete(user.id, post_id)
    return Response(status_code=204)
