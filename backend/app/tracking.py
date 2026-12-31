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


class EpisodeSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    episode_number: StrictInt = Field(ge=1, le=2147483647)


class EpisodeBatch(BaseModel):
    """Each checked episode has its own retry-safe ID and independent journal entry."""

    model_config = ConfigDict(extra="forbid")
    tmdb_id: StrictInt = Field(gt=0, le=2147483647)
    season_number: StrictInt = Field(ge=0, le=2147483647)
    episodes: list[EpisodeSelection] = Field(min_length=1, max_length=100)
    watched_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def validate_selection(self):
        if self.watched_at and self.watched_at > datetime.now(timezone.utc):
            raise ValueError("A watch date cannot be in the future.")
        if (len({e.id for e in self.episodes}) != len(self.episodes)
                or len({e.episode_number for e in self.episodes}) != len(self.episodes)):
            raise ValueError("Choose each episode just once.")
        return self

    def watches(self):
        when = self.model_dump(include={"watched_at"}, exclude_unset=True)
        return [Watch(media_type="tv", tmdb_id=self.tmdb_id, season_number=self.season_number,
                      episode_number=ep.episode_number, id=ep.id, **when)
                for ep in sorted(self.episodes, key=lambda e: e.episode_number)]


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


def episode_metadata(watches: list[Watch], facts: dict) -> list[dict]:
    first = watches[0]
    if first.media_type == "movie":
        return [{}]
    season = first.season_number
    data = tmdb_get(f"/tv/{first.tmdb_id}/season/{season}")
    episodes = {ep["episode_number"]: ep for ep in verified_season_episodes(data, season)}
    last_season, last_episode, _ = facts["release_boundary"]
    # Air dates are calendar days. Allow any viewer whose local day has begun.
    latest_day = (datetime.now(timezone.utc) + timedelta(hours=14)).date().isoformat()
    selected = []
    for watch in watches:
        ep = episodes.get(watch.episode_number)
        if not ep or ep.get("season_number", season) != season:
            raise APIError(422, "invalid_episode", "That episode could not be verified.")
        air = ep.get("air_date")
        if ((air and (not isinstance(air, str) or air > latest_day))
                or (not air and last_season and (season, watch.episode_number) > (last_season, last_episode))):
            raise APIError(422, "upcoming_episode", "Choose episodes that have already aired.")
        selected.append(ep)
    return selected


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


def previous_watches(conn, owner: str, watches: list[Watch]) -> list[dict]:
    rows = conn.execute(f"""select {EVENT} from public.watch_events
                          where user_id=%s and id=any(%s::uuid[])""",
                        (owner, [w.id for w in watches])).fetchall()
    if not rows:
        return []
    found = {row["id"]: row for row in rows}
    if len(rows) != len(watches):
        raise APIError(409, "partial_watch", "Some of these watches changed. Refresh your history.")
    return [replay_response(found[w.id], w) for w in watches]


def sync_episodes(conn, key: tuple, rows: list[dict]):
    """Restore the newest remaining play for each affected episode, even for backdated edits."""
    args = (key[0], key[2], rows[0]["season_number"], [row["episode_number"] for row in rows])
    conn.execute("""
        with latest as (
          select distinct on (episode_number) user_id, tmdb_id, season_number, episode_number,
                 coalesce(watched_at, logged_at) as activity, watch_order
            from public.watch_events where user_id=%s and media_type='tv' and tmdb_id=%s
            and season_number=%s and episode_number=any(%s::integer[])
            order by episode_number, activity desc, watch_order desc
        ), removed as (
          delete from public.watched_episodes where user_id=%s and tmdb_id=%s
            and season_number=%s and episode_number=any(%s::integer[])
            and episode_number not in (select episode_number from latest)
        )
        insert into public.watched_episodes (user_id,tmdb_id,season_number,episode_number,watched_at,watch_order)
          select user_id,tmdb_id,season_number,episode_number,activity,watch_order from latest
          order by episode_number
        on conflict (user_id,tmdb_id,season_number,episode_number)
          do update set watched_at=excluded.watched_at, watch_order=excluded.watch_order
        """, (*args, *args))


def insert_watches(conn, key, watches: list[Watch], episodes: list[dict], facts: dict):
    first = watches[0]
    prior = conn.execute("""select status, queued_at from public.saved_titles
            where user_id=%s and media_type=%s and tmdb_id=%s for update""", key).fetchone() or {}
    payload = [{"id": str(watch.id), "number": watch.episode_number, "name": ep.get("name"),
                "still": ep.get("still_path"), "minutes": positive(ep.get("runtime")) or facts["minutes"]}
               for watch, ep in zip(watches, episodes, strict=True)]
    # One statement gives every episode the same log time, with watch_order
    # breaking ties by episode number. Never accept client-supplied metadata.
    rows = conn.execute(f"""
        insert into public.watch_events (user_id, media_type, tmdb_id, id, season_number, episode_number,
          episode_name, still_path, minutes, watched_at, rating, note, prior_status, prior_queue)
        select %s,%s,%s,e.id,%s,e.number,e.name,e.still,e.minutes,
          case when %s then %s::timestamptz else statement_timestamp() end, %s,%s,
          case when e.id=%s then %s else 'watching' end, case when e.id=%s then %s::timestamptz end
        from jsonb_to_recordset(%s) as e(id uuid, number integer, name text, still text, minutes integer)
        order by e.number on conflict (user_id,id) do nothing returning {EVENT}
        """, (*key, first.season_number, "watched_at" in first.model_fields_set, first.watched_at,
              first.rating, first.note, first.id, prior.get("status"), first.id, prior.get("queued_at"),
              Jsonb(payload))).fetchall()
    if not rows:
        replay = previous_watches(conn, key[0], watches)
        if replay:
            return replay
    if len(rows) != len(watches):
        # A concurrent retry or a conflicting ID must never create a partial batch.
        raise APIError(409, "watch_conflict", "Some watch IDs are already in use. Refresh your history.")
    save_facts(conn, key[0], facts)
    status = "watched" if first.media_type == "movie" else "watching"
    conn.execute("""
        insert into public.saved_titles (user_id,media_type,tmdb_id,status) values (%s,%s,%s,%s)
        on conflict (user_id,media_type,tmdb_id) do update set status=excluded.status, queued_at=null
        """, (*key, status))
    if first.media_type == "tv":
        sync_episodes(conn, key, rows)
    return sorted(rows, key=lambda row: row["episode_number"] or 0)


def record_watches(watches: list[Watch], user: User, settings: Config):
    with journal(settings, user) as conn:
        existing = previous_watches(conn, user.id, watches)
        if existing:
            return existing
    first = watches[0]
    facts = title_facts(first.media_type, first.tmdb_id)
    episodes = episode_metadata(watches, facts)
    key = (user.id, first.media_type, first.tmdb_id)
    with journal(settings, user) as conn:
        lock_title(conn, key)
        return insert_watches(conn, key, watches, episodes, facts)


@router.post("/watches", status_code=201)
def log_watch(body: Watch, user: User, settings: Config):
    return record_watches([body], user, settings)[0]


@router.post("/watches/batch", status_code=201)
def log_episodes(body: EpisodeBatch, user: User, settings: Config):
    return {"items": record_watches(body.watches(), user, settings)}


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
            sync_episodes(conn, key, [row])
        return row


def remove_watches(conn, key, ids: list[UUID], undo: bool):
    saved = conn.execute("""select status, queued_at from public.saved_titles
            where user_id=%s and media_type=%s and tmdb_id=%s for update""", key).fetchone()
    rows = conn.execute("""delete from public.watch_events where user_id=%s and media_type=%s
            and tmdb_id=%s and id=any(%s::uuid[])
            returning season_number, episode_number, prior_status, prior_queue, watch_order""",
            (*key, ids)).fetchall()
    if len(rows) != len(ids):
        raise APIError(404, "watch_not_found", "This watch could not be found.")
    if key[1] == "tv":
        sync_episodes(conn, key, rows)
    if not saved or saved["status"] not in ("watched", "watching"):
        return
    row = min(rows, key=lambda r: r["watch_order"])
    latest = conn.execute("""select max(watch_order) as last from public.watch_events
            where user_id=%s and media_type=%s and tmdb_id=%s""", key).fetchone()["last"]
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


@router.delete("/watches/{watch_id}", status_code=204)
def delete_watch(watch_id: UUID, user: User, settings: Config, undo: bool = False):
    with journal(settings, user) as conn:
        key = event_key(conn, user, watch_id)
        remove_watches(conn, key, [watch_id], undo)
    return Response(status_code=204)


@router.post("/watches/batch/undo", status_code=204)
def undo_episodes(body: EpisodeBatch, user: User, settings: Config):
    key = (user.id, "tv", body.tmdb_id)
    with journal(settings, user) as conn:
        lock_title(conn, key)
        rows = previous_watches(conn, user.id, body.watches())
        if rows:
            if len({row["logged_at"] for row in rows}) != 1 or any(
                    row["rating"] is not None or row["note"] is not None for row in rows):
                raise APIError(409, "watch_changed", "These watches changed. Edit them in your history.")
            remove_watches(conn, key, [row["id"] for row in rows], True)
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
