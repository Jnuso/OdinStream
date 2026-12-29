"""Personal time-range statistics over individual viewings, including rewatches."""

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Query

from app.errors import APIError
from app.favorite_people import Config, User
from app.tracking import journal

router = APIRouter(prefix="/api/me", tags=["viewing stats"])
Period = Literal["week", "month", "year", "all"]


def month_start(day: date, delta: int = 0) -> date:
    year, month = divmod(day.year * 12 + day.month - 1 + delta, 12)
    return date(year, month + 1, 1)


def start_of(period: Period, today: date) -> date | None:
    if period == "week":
        return today - timedelta(days=today.weekday())
    if period == "month":
        return month_start(today)
    if period == "year":
        return today.replace(day=1, month=1)
    return None


def time_buckets(period: Period, today: date, first: date) -> list[date]:
    if period == "all":
        return [date(year, 1, 1) for year in range(first.year, today.year + 1)]
    if period == "year":
        return [date(today.year, month, 1) for month in range(1, today.month + 1)]
    step = 7 if period == "month" else 1
    return [first + timedelta(days=n) for n in range(0, (today - first).days + 1, step)]


def statistics(rows, facts: dict, today: date, period: Period, zone: ZoneInfo) -> dict:
    start = start_of(period, today)
    first = start or today
    trend = {month_start(today, i): 0 for i in range(-3, 1)}
    genres = defaultdict(lambda: {"plays": 0, "minutes": 0, "rated": 0, "total": 0})
    actors, actor_info = Counter(), {}
    by_day, distribution = Counter(), Counter()
    movies = episodes = repeats = minutes = missing = unknown = rated = 0
    score = 0
    top = None
    for row in rows:
        key = (row["media_type"], row["tmdb_id"])
        info = facts.get(key, {})
        duration = row["minutes"] or info.get("minutes") or 0
        day = row["watched_at"].astimezone(zone).date() if row["watched_at"] else None
        if day is None:
            unknown += 1
            if start:
                continue
        else:
            month = month_start(day)
            if month in trend and day.day <= today.day:
                trend[month] += duration
            if day > today or (start and day < start):
                continue
            first = min(first, day)
            by_day[day] += duration
        if key[0] == "movie":
            movies += 1
        else:
            episodes += 1
        repeats += int(row["rewatch"])
        minutes += duration
        missing += int(not duration)
        genre = genres[info.get("genre") or "Unknown"]
        genre["plays"] += 1
        genre["minutes"] += duration
        for person in info.get("actors", []):
            actors[person["id"]] += 1
            actor_info[person["id"]] = person
        rating = row["rating"]
        if rating is None:
            continue
        score += rating
        rated += 1
        genre["rated"] += 1
        genre["total"] += rating
        distribution[min(int(rating * 2), 19)] += 1
        if not top or rating > top["rating"]:
            top = {"media_type": key[0], "id": key[1], "name": info.get("name"),
                   "poster_path": info.get("poster_path"), "backdrop_path": info.get("backdrop_path"),
                   "release_date": info.get("release_date"), "rating": rating,
                   "season_number": row["season_number"], "episode_number": row["episode_number"]}
    buckets = time_buckets(period, today, first)
    times = dict.fromkeys(buckets, 0)
    for day, total in by_day.items():
        if period == "all":
            bucket = day.replace(month=1, day=1)
        elif period == "year":
            bucket = month_start(day)
        elif period == "month":
            bucket = day.replace(day=1 + 7 * ((day.day-1)//7))
        else:
            bucket = day
        times[bucket] += total
    return {
        "period": period, "first": first, "today": today,
        "movies": movies, "episodes": episodes, "minutes": minutes, "rewatches": repeats,
        "unknown_dates": unknown, "unknown_runtimes": missing,
        "rating": round(score/rated, 1) if rated else None, "rated": rated, "top": top,
        "hours": [{"start": day, "minutes": times[day]} for day in buckets],
        "trend": [{"start": day, "minutes": total} for day, total in trend.items()],
        "distribution": [{"from": n/2, "count": distribution[n]}
                         for n in range(min(distribution, default=0), max(distribution, default=-1)+1)],
        "genres": [{"name": name, "plays": group["plays"], "minutes": group["minutes"],
                    "rating": round(group["total"]/group["rated"], 1) if group["rated"] else None}
                   for name, group in sorted(genres.items(), key=lambda item: (-item[1]["plays"], item[0]))],
        "actors": [{**actor_info[key], "plays": total} for key, total in actors.most_common(4)],
    }


@router.get("/statistics")
def read_statistics(user: User, settings: Config, period: Period = "month",
                    tz: str = Query("UTC", min_length=1, max_length=100)):
    try:
        zone = ZoneInfo(tz)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise APIError(422, "invalid_timezone", "Choose a valid time zone.") from exc
    today = datetime.now(zone).date()
    start = start_of(period, today)
    earliest = min(month_start(today, -3), start) if start else None
    since = datetime.combine(earliest, datetime.min.time(), zone) if earliest else None
    with journal(settings, user) as conn:
        # Rank before filtering so a rewatch of last year's movie counts as a repeat.
        rows = conn.execute("""
            with history as (
                select media_type, tmdb_id, season_number, episode_number, minutes, watched_at,
                       rating::float8 as rating, watch_order,
                       row_number() over (partition by media_type,tmdb_id,season_number,episode_number
                         order by coalesce(watched_at,logged_at),watch_order)>1 as rewatch
                from public.watch_events where user_id=%s
            )
            select * from history where %s::timestamptz is null or watched_at is null or watched_at >= %s
            order by watched_at desc nulls last, watch_order desc
        """, (user.id, since, since)).fetchall()
        titles = conn.execute("""
            select m.media_type,m.tmdb_id,m.name,m.poster_path,m.backdrop_path,m.release_date,m.genre,m.minutes,m.actors
            from public.library_title_facts m where m.user_id=%s and exists (
                select 1 from public.watch_events w where w.user_id=m.user_id
                and (w.media_type,w.tmdb_id)=(m.media_type,m.tmdb_id)
                and (%s::timestamptz is null or w.watched_at >= %s))
        """, (user.id, since, since)).fetchall()
    return statistics(rows, {(item["media_type"],item["tmdb_id"]): item for item in titles}, today, period, zone)
