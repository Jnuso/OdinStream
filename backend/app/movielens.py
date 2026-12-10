"""Read the optional MovieLens candidate source without making Discover depend on it."""

from dataclasses import dataclass
import logging

from psycopg import Error
from psycopg_pool import PoolTimeout

from app.db import user_connection
from app.settings import Settings

logger = logging.getLogger(__name__)
MIN_POSITIVE_MOVIES = 3
MAX_SEEDS = 8
MAX_CANDIDATES = 12


@dataclass(frozen=True)
class MovieLensMatch:
    tmdb_id: int
    source_title: str
    source_tmdb_id: int
    score: float


def movie_matches(settings: Settings, user_id: str, ratings: list[dict]) -> list[MovieLensMatch] | None:
    if not settings.movielens_model_version or not settings.database_url:
        return []
    positive = {row["tmdb_id"]: row for row in ratings
                if row["media_type"] == "movie" and row["rating"] >= 4}
    if len(positive) < MIN_POSITIVE_MOVIES:
        return []
    ids = list(positive)[:MAX_SEEDS]
    weights = [float(positive[id_]["rating"]) - 3 for id_ in ids]
    try:
        with user_connection(settings.database_url, user_id) as conn:
            conn.execute("set local statement_timeout = '300ms'")
            rows = conn.execute("""
                with matches as (
                    select n.candidate_tmdb_id, n.source_tmdb_id,
                           n.similarity * seed.weight as score
                    from unnest(%s::bigint[], %s::float8[]) as seed(id, weight)
                    cross join lateral (
                        select candidate_tmdb_id, source_tmdb_id, similarity
                        from public.movielens_neighbors
                        where model_version = %s and source_tmdb_id = seed.id
                        order by similarity desc, candidate_tmdb_id
                        limit 30
                    ) n
                )
                select candidate_tmdb_id, sum(score) as combined,
                       (array_agg(source_tmdb_id order by score desc, source_tmdb_id))[1]
                from matches
                group by candidate_tmdb_id
                order by combined desc, candidate_tmdb_id
                limit %s
            """, (ids, weights, settings.movielens_model_version, MAX_CANDIDATES)).fetchall()
    except (Error, PoolTimeout):
        logger.warning("MovieLens lookup unavailable; using catalog recommendations.")
        return None
    return [MovieLensMatch(candidate, positive[source]["title_name"], source, score)
            for candidate, score, source in rows]
