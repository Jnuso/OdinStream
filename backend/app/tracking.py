"""Private watch journal. Only explicit log actions can add repeat plays."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Response
import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, model_validator

from app.catalog import MediaType, optional_object_rows, summarize, tmdb_get, verified_season_episodes
from app.db import user_connection
from app.errors import APIError
from app.favorite_people import Config, User

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/me", tags=["private tracking"])
TitleId = Annotated[int, Path(gt=0, le=2147483647)]
EVENT = """id, media_type, tmdb_id, season_number, episode_number, episode_name, still_path,
           minutes, watched_at, logged_at, rating::float8 as rating, note"""


@contextmanager
def journal(settings: Config, user: User):
    if not settings.database_url:
        raise APIError(503, "tracking_unavailable", "Your watch history is unavailable.")
    try:
        with user_connection(settings.database_url, user.id, row_factory=dict_row) as conn:
            yield conn
    except psycopg.Error as exc:
        logger.exception("Watch history operation failed")
        raise APIError(503, "tracking_unavailable", "Couldn’t access your watch history. Try again.") from exc


Score = Annotated[float, Field(strict=True, ge=1, le=10, multiple_of=0.1, allow_inf_nan=False)]


class ShowRating(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rating: Score


class WatchEdit(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    rating: Score | None = None
    note: str | None = Field(default=None, max_length=2000)
    watched_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def validate_time(self):
        if self.watched_at and self.watched_at > datetime.now(timezone.utc):
            raise ValueError("A watch date cannot be in the future.")
        return self


class Watch(WatchEdit):
    id: UUID
    media_type: MediaType
    tmdb_id: StrictInt = Field(gt=0, le=2147483647)
    season_number: StrictInt | None = Field(default=None, ge=0, le=2147483647)
    episode_number: StrictInt | None = Field(default=None, ge=1, le=2147483647)

    @model_validator(mode="after")
    def validate_kind(self):
        episode = self.season_number is not None and self.episode_number is not None
        if self.media_type == "tv" and not episode:
            raise ValueError("Choose a season and an episode.")
        if self.media_type == "movie" and (self.season_number is not None or self.episode_number is not None):
            raise ValueError("Movies cannot have episodes.")
        return self


def positive(value):
    return value if type(value) is int and 0 < value <= 2147483647 else None


def release_boundary(data: dict, now: datetime) -> tuple[int | None, int | None, datetime | None]:
    last = data.get("last_episode_to_air")
    if not isinstance(last, dict) or not positive(last.get("season_number")) or not positive(last.get("episode_number")):
        return None, None, None
    # Keep checking ended shows for revivals. For active series, refresh
    # before the next air date in any viewer's time zone, or after six hours.
    final = data.get("status") in ("Ended", "Canceled")
    expires = now + (timedelta(days=7) if final else timedelta(hours=6))
    upcoming = data.get("next_episode_to_air")
    if isinstance(upcoming, dict) and isinstance(upcoming.get("air_date"), str):
        try:
            day = date.fromisoformat(upcoming["air_date"])
            expires = min(expires, datetime.combine(day, datetime.min.time(), timezone.utc) - timedelta(hours=14))
        except ValueError:
            pass
    return last["season_number"], last["episode_number"], expires


def title_facts(media_type: str, tmdb_id: int) -> dict:
    """Use the same catalog key as the detail view. Never trust client artwork or runtime."""
    credits = "credits" if media_type == "movie" else "aggregate_credits"
    append = f"watch/providers,{credits}" + (",release_dates" if media_type == "movie" else "")
    data = tmdb_get(f"/{media_type}/{tmdb_id}", {"append_to_response": append})
    title = summarize(data, media_type)
    if (positive(title["id"]) != tmdb_id or not isinstance(title["name"], str)
            or not title["name"].strip() or data.get("adult")):
        raise APIError(404, "title_not_found", "This title could not be verified.")
    people = data.get(credits)
    actors = {}
    for actor in optional_object_rows(people.get("cast") if isinstance(people, dict) else None):
        if positive(actor.get("id")) and isinstance(actor.get("name"), str) and actor["name"]:
            actors[actor["id"]] = {key: actor.get(key) for key in ("id", "name", "profile_path")}
        if len(actors) == 12:
            break
    genre = next((row["name"] for row in optional_object_rows(data.get("genres"))
                  if isinstance(row.get("name"), str) and row["name"]), None)
    minutes = positive(data.get("runtime"))
    if media_type == "tv":
        lengths = data.get("episode_run_time")
        last = data.get("last_episode_to_air")
        minutes = next((n for n in lengths if positive(n)), None) if isinstance(lengths, list) else None
        if not minutes and isinstance(last, dict):
            minutes = positive(last.get("runtime"))
    boundary = release_boundary(data, datetime.now(timezone.utc)) if media_type == "tv" else (None, None, None)
    return {**title, "backdrop_path": data.get("backdrop_path"), "genre": genre, "release_boundary": boundary,
            "minutes": minutes, "actors": list(actors.values())}


def save_facts(conn, owner: str, facts: dict):
    conn.execute("""
        insert into public.library_title_facts
          (user_id, media_type, tmdb_id, name, poster_path, backdrop_path, release_date, genre, minutes, actors,
           released_season, released_episode, check_after)
        values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        on conflict (user_id, media_type, tmdb_id) do update set
          name=excluded.name, poster_path=excluded.poster_path, backdrop_path=excluded.backdrop_path,
          release_date=excluded.release_date, genre=excluded.genre, minutes=excluded.minutes, actors=excluded.actors,
          released_season=excluded.released_season, released_episode=excluded.released_episode, check_after=excluded.check_after
        """, (owner, facts["media_type"], facts["id"], facts["name"], facts["poster_path"],
              facts["backdrop_path"], facts["release_date"], facts["genre"], facts["minutes"], Jsonb(facts["actors"]),
              *facts["release_boundary"]))


@router.put("/show-ratings/{tmdb_id}", status_code=204)
def rate_show(tmdb_id: TitleId, body: ShowRating, user: User, settings: Config) -> Response:
    facts = title_facts("tv", tmdb_id)
    with journal(settings, user) as conn:
        save_facts(conn, user.id, facts)
        conn.execute("""
            insert into public.show_ratings (user_id, tmdb_id, rating)
            values (%s, %s, %s)
            on conflict (user_id, tmdb_id) do update
              set rating=excluded.rating, updated_at=statement_timestamp()
            where show_ratings.rating is distinct from excluded.rating
        """, (user.id, tmdb_id, body.rating))
    return Response(status_code=204)


@router.delete("/show-ratings/{tmdb_id}", status_code=204)
def clear_show_rating(tmdb_id: TitleId, user: User, settings: Config) -> Response:
    with journal(settings, user) as conn:
        conn.execute("delete from public.show_ratings where user_id=%s and tmdb_id=%s", (user.id, tmdb_id))
    return Response(status_code=204)


def verified_episode(body: Watch) -> dict:
    if body.media_type == "movie":
        return {}
    season = tmdb_get(f"/tv/{body.tmdb_id}/season/{body.season_number}")
    for episode in verified_season_episodes(season, body.season_number):
        if episode["episode_number"] == body.episode_number:
            if episode.get("season_number", body.season_number) != body.season_number:
                break
            return episode
    raise APIError(422, "invalid_episode", "That episode could not be verified.")


def lock_title(conn, key):
    # Serialize changes even when a title has no saved entry yet, e.g. two
    # devices logging the first episode while Undo is also in flight.
    conn.execute("select pg_advisory_xact_lock(hashtextextended(%s, 0))", (":".join(map(str, key)),))


def find_event(conn, user_id: str, watch_id: UUID):
    return conn.execute(f"select {EVENT} from public.watch_events where user_id=%s and id=%s",
                        (user_id, watch_id)).fetchone()


def replay_response(existing: dict, body: Watch):
    if any(existing[key] != getattr(body, key) for key in ("media_type", "tmdb_id", "season_number", "episode_number")):
        raise APIError(409, "watch_conflict", "This watch ID has already been used.")
    return existing


def sync_episode(conn, key: tuple, row: dict):
    coordinates = (key[0], key[2], row["season_number"], row["episode_number"])
    latest = conn.execute("""
        select coalesce(watched_at,logged_at) as activity, watch_order from public.watch_events
        where user_id=%s and media_type='tv' and tmdb_id=%s and season_number=%s and episode_number=%s
        order by activity desc, watch_order desc limit 1
        """, coordinates).fetchone()
    if latest:
        conn.execute("""
            insert into public.watched_episodes (user_id,tmdb_id,season_number,episode_number,watched_at,watch_order)
            values (%s,%s,%s,%s,%s,%s)
            on conflict (user_id,tmdb_id,season_number,episode_number)
              do update set watched_at=excluded.watched_at, watch_order=excluded.watch_order
            """, (*coordinates, latest["activity"], latest["watch_order"]))
    else:
        conn.execute("""delete from public.watched_episodes where user_id=%s and tmdb_id=%s
                      and season_number=%s and episode_number=%s""", coordinates)


@router.post("/watches", status_code=201)
def log_watch(body: Watch, user: User, settings: Config):
    with journal(settings, user) as conn:
        existing = find_event(conn, user.id, body.id)
        if existing:
            return replay_response(existing, body)
    # Keep remote work outside the transaction and off the connection pool.
    facts = title_facts(body.media_type, body.tmdb_id)
    episode = verified_episode(body)
    key = (user.id, body.media_type, body.tmdb_id)
    with journal(settings, user) as conn:
        lock_title(conn, key)
        prior = conn.execute("""select status, queued_at from public.saved_titles
                where user_id=%s and media_type=%s and tmdb_id=%s for update""", key).fetchone() or {}
        row = conn.execute(f"""
            insert into public.watch_events (user_id, media_type, tmdb_id, id, season_number, episode_number,
              episode_name, still_path, minutes, watched_at, rating, note, prior_status, prior_queue)
            values (%s,%s,%s,%s,%s,%s,%s,%s,%s,case when %s then %s::timestamptz else statement_timestamp() end,
                    %s,%s,%s,%s) on conflict (user_id,id) do nothing returning {EVENT}
            """, (*key, body.id, body.season_number, body.episode_number, episode.get("name"),
                  episode.get("still_path"), positive(episode.get("runtime")) or facts["minutes"],
                  "watched_at" in body.model_fields_set, body.watched_at, body.rating, body.note,
                  prior.get("status"), prior.get("queued_at"))).fetchone()
        if not row:
            return replay_response(find_event(conn, user.id, body.id), body)
        save_facts(conn, user.id, facts)
        status = "watched" if body.media_type == "movie" else "watching"
        conn.execute("""
            insert into public.saved_titles (user_id,media_type,tmdb_id,status) values (%s,%s,%s,%s)
            on conflict (user_id,media_type,tmdb_id) do update set status=excluded.status, queued_at=null
            """, (*key, status))
        if body.media_type == "tv":
            sync_episode(conn, key, row)
        return row


def event_key(conn, user: User, watch_id: UUID) -> tuple:
    row = find_event(conn, user.id, watch_id)
    if not row:
        raise APIError(404, "watch_not_found", "This watch could not be found.")
    key = (user.id, row["media_type"], row["tmdb_id"])
    lock_title(conn, key)
    return key


@router.patch("/watches/{watch_id}")
def edit_watch(watch_id: UUID, body: WatchEdit, user: User, settings: Config):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise APIError(422, "empty_edit", "Choose a change to save.")
    with journal(settings, user) as conn:
        key = event_key(conn, user, watch_id)
        # The only possible keys are the three fields of WatchEdit (extra=forbid).
        assignments = ", ".join(f"{field}=%s" for field in changes)
        row = conn.execute(f"""update public.watch_events set {assignments}
                where user_id=%s and id=%s returning {EVENT}""", (*changes.values(), user.id, watch_id)).fetchone()
        if not row:
            raise APIError(404, "watch_not_found", "This watch could not be found.")
        if row["media_type"] == "tv" and "watched_at" in changes:
            sync_episode(conn, key, row)
        return row


@router.delete("/watches/{watch_id}", status_code=204)
def delete_watch(watch_id: UUID, user: User, settings: Config, undo: bool = False):
    with journal(settings, user) as conn:
        key = event_key(conn, user, watch_id)
        saved = conn.execute("""select status, queued_at from public.saved_titles
                where user_id=%s and media_type=%s and tmdb_id=%s for update""", key).fetchone()
        row = conn.execute("""delete from public.watch_events where user_id=%s and id=%s
                returning season_number, episode_number, prior_status, prior_queue, watch_order""",
                (user.id, watch_id)).fetchone()
        if not row:
            raise APIError(404, "watch_not_found", "This watch could not be found.")
        if key[1] == "tv":
            sync_episode(conn, key, row)
        latest = conn.execute("""select max(watch_order) as last from public.watch_events
                where user_id=%s and media_type=%s and tmdb_id=%s""", key).fetchone()["last"]
        if saved and saved["status"] in ("watched", "watching"):
            restore = undo and (latest is None or latest < row["watch_order"]) and not saved["queued_at"]
            if restore and row["prior_status"] and (latest or row["prior_status"] != "watched"):
                conn.execute("""update public.saved_titles set status=%s, queued_at=%s
                        where user_id=%s and media_type=%s and tmdb_id=%s""",
                             (row["prior_status"], row["prior_queue"], *key))
            elif latest is None:
                if saved["queued_at"]:
                    conn.execute("""update public.saved_titles set status='watchlist'
                                where user_id=%s and media_type=%s and tmdb_id=%s""", key)
                else:
                    conn.execute("delete from public.saved_titles where user_id=%s and media_type=%s and tmdb_id=%s", key)
    return Response(status_code=204)


@router.put("/watchlist/{media_type}/{tmdb_id}")
def queue_title(media_type: MediaType, tmdb_id: TitleId, user: User, settings: Config):
    facts = title_facts(media_type, tmdb_id)
    key = (user.id, media_type, tmdb_id)
    with journal(settings, user) as conn:
        lock_title(conn, key)
        save_facts(conn, user.id, facts)
        conn.execute("""
            insert into public.saved_titles (user_id, media_type, tmdb_id, status, queued_at)
            values (%s,%s,%s,'watchlist',statement_timestamp())
            on conflict (user_id,media_type,tmdb_id) do update set queued_at=excluded.queued_at
            where saved_titles.queued_at is null
            """, key)
    return {"queued": True}


@router.delete("/watchlist/{media_type}/{tmdb_id}", status_code=204)
def unqueue_title(media_type: MediaType, tmdb_id: TitleId, user: User, settings: Config):
    key = (user.id, media_type, tmdb_id)
    with journal(settings, user) as conn:
        lock_title(conn, key)
        conn.execute("""delete from public.saved_titles where user_id=%s and media_type=%s
                     and tmdb_id=%s and status='watchlist'""", key)
        conn.execute("""update public.saved_titles set queued_at=null
                     where user_id=%s and media_type=%s and tmdb_id=%s and queued_at is not null""", key)
    return Response(status_code=204)
