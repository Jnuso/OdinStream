"""Private viewing totals and catalog-derived estimates."""

from collections import Counter
from concurrent.futures import wait
from time import monotonic

from fastapi import APIRouter, Depends, Query

from app.accounts import current_user
from app.auth import AuthenticatedUser
from app.catalog import cached_tmdb_response, tmdb_get
from app.errors import APIError
from app.library import PostgresLibraryStore, library_store
from app.tmdb_resilience import get_catalog_executor

router = APIRouter(prefix="/api/me", tags=["viewing stats"])
PAGE_SIZE = 16
CATALOG_DEADLINE = 4.0

HISTORY = """
    with episodes as (
        select tmdb_id, count(*) filter (where season_number > 0) as episodes,
               count(*) filter (where season_number = 0) as specials, max(watched_at) as activity
        from public.watched_episodes where user_id = %s group by tmdb_id
    ), completed as (
        select media_type, tmdb_id, updated_at
        from public.saved_titles where user_id = %s and status in ('watched', 'completed')
    ), history as (
        select coalesce(c.media_type, 'tv') as media_type, coalesce(c.tmdb_id, e.tmdb_id) as tmdb_id,
               c.tmdb_id is not null as completed, coalesce(e.episodes, 0) as episodes,
               coalesce(e.specials, 0) as specials, greatest(c.updated_at, e.activity) as activity
        from completed c full join episodes e on c.media_type = 'tv' and c.tmdb_id = e.tmdb_id
    )
    select *, count(*) over () as total_titles,
        count(*) filter (where media_type = 'movie') over () as movies,
        count(*) filter (where media_type = 'tv') over () as shows
    from history order by activity desc, media_type, tmdb_id limit %s offset %s
"""


def positive_number(value: object) -> int:
    return value if type(value) is int and value > 0 else 0


def title_stats(row: dict, deadline: float) -> tuple[int | None, set[str]]:
    media_type = row["media_type"]
    path = f"/{media_type}/{row['tmdb_id']}"
    credits = "aggregate_credits" if media_type == "tv" else "credits"
    data = cached_tmdb_response(path, {"append_to_response": f"watch/providers,{credits}"})
    if data is None:
        remaining = deadline - monotonic()
        if remaining <= 0:
            return None, set()
        try:
            data = tmdb_get(path, timeout=remaining)
        except APIError:
            return None, set()

    genre_rows = data.get("genres")
    genres = {genre["name"].strip() for genre in genre_rows if isinstance(genre, dict)
              and isinstance(genre.get("name"), str) and genre["name"].strip()} if isinstance(genre_rows, list) else set()
    if media_type == "movie":
        return positive_number(data.get("runtime")) or None, genres

    regular_episodes = row["episodes"]
    if row["completed"]:
        regular_episodes = max(regular_episodes, positive_number(data.get("number_of_episodes")))
    runtimes = data.get("episode_run_time")
    runtime = next((item for item in runtimes if positive_number(item)), 0) if isinstance(runtimes, list) else 0
    if not runtime and isinstance(data.get("last_episode_to_air"), dict):
        runtime = positive_number(data["last_episode_to_air"].get("runtime"))
    episode_count = regular_episodes + row["specials"]
    return runtime * episode_count if runtime and episode_count else None, genres


def summarize_catalog(rows: list[dict]) -> dict:
    minutes = runtime_titles = genre_titles = 0
    genres: Counter[str] = Counter()
    if rows:
        deadline = monotonic() + CATALOG_DEADLINE
        executor = get_catalog_executor()
        futures = []
        for row in rows:
            try:
                futures.append(executor.submit(title_stats, row, deadline))
            except RuntimeError:
                # Catalog enrichment is optional if the executor is shutting down.
                break
        finished, unfinished = wait(futures, timeout=max(0, deadline - monotonic()))
        for future in unfinished:
            future.cancel()
        for future in finished:
            if future.cancelled():
                continue
            runtime, names = future.result()
            if runtime is not None:
                minutes += runtime
                runtime_titles += 1
            if names:
                genres.update(names)
                genre_titles += 1
    return {
        "minutes": minutes,
        "runtime_titles": runtime_titles,
        "genre_titles": genre_titles,
        "genres": [{"name": name, "count": count} for name, count in sorted(genres.items())],
    }


@router.get("/stats")
def read_stats(offset: int = Query(default=0, ge=0), user: AuthenticatedUser = Depends(current_user),
               library: PostgresLibraryStore = Depends(library_store)) -> dict:
    rows = library.run(user.id, HISTORY, (user.id, user.id, PAGE_SIZE, offset), many=True)
    totals = rows[0] if rows else {}
    if offset and not rows:
        raise APIError(404, "stats_page_not_found", "This part of your watch history is no longer available. Reload your stats.")
    ratings = library.run(user.id, """
        select rating, count(*) as count from public.posts where user_id = %s group by rating order by rating
    """, (user.id,), many=True) if offset == 0 else []
    next_offset = offset + len(rows)
    return {
        "titles": totals.get("total_titles", 0),
        "movies": totals.get("movies", 0),
        "shows": totals.get("shows", 0),
        "ratings": [{"stars": float(row["rating"]), "count": row["count"]} for row in ratings],
        "catalog": summarize_catalog(rows),
        "next_offset": next_offset if next_offset < totals.get("total_titles", 0) else None,
    }
