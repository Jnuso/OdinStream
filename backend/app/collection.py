"""Library index and paged viewing timeline, scoped to one authenticated viewer."""

from concurrent.futures import wait
from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from app.catalog import MediaType
from app.errors import APIError
from app.favorite_people import Config, User
from app.tmdb_resilience import get_catalog_executor
from app.tracking import journal, save_facts, title_facts

router = APIRouter(prefix="/api/me", tags=["private tracking"])

# The index carries one entry per movie or show, without private note bodies.
# A rewatch without a rating doesn't clear the previous score. For a series
# only the latest rating of each distinct episode contributes to the average.
INDEX = """
with plays as (
    select media_type, tmdb_id, season_number, episode_number, id, rating, watched_at,
           coalesce(watched_at,logged_at) as activity, watch_order
    from public.watch_events where user_id=%(owner)s
      and (%(id)s::bigint is null or (media_type,tmdb_id)=(%(kind)s::text,%(id)s))
), latest as (
    select distinct on (media_type,tmdb_id) *,
        count(*) over (partition by media_type,tmdb_id) as plays
    from plays order by media_type,tmdb_id,activity desc,watch_order desc
), last_regular as (
    select distinct on (tmdb_id) tmdb_id, season_number, episode_number
    from plays where media_type='tv' and season_number>0
    order by tmdb_id, activity desc, watch_order desc
), seasons as (
    -- Merge adjacent episodes and repeat plays into compact inclusive runs.
    -- One full season typically costs just three numbers in the library index.
    select tmdb_id, season_number,
           range_agg(int8range(episode_number,episode_number::bigint+1)) as spans
    from plays where media_type='tv' and season_number>0
    group by tmdb_id,season_number
), season_progress as (
    select s.tmdb_id, r.season_number, r.episode_number,
           array_agg(array[s.season_number,lower(span),upper(span)-1]
                     order by s.season_number, lower(span)) as runs,
           sum(upper(span)-lower(span)) filter (where s.season_number=r.season_number) as watched,
           max(upper(span)-1) filter (where s.season_number=1 and lower(span)=1) as first_through
    from seasons s join last_regular r using(tmdb_id) cross join lateral unnest(s.spans) as ranges(span)
    group by s.tmdb_id,r.season_number,r.episode_number
), scores as (
    select media_type, tmdb_id, round(avg(rating),1) as score, count(*) as rated,
           max(activity) as rated_at,
           (array_agg(id order by watch_order desc))[1] as rating_id
    from (
        select distinct on (media_type,tmdb_id,season_number,episode_number) *
        from plays where rating is not null
        order by media_type,tmdb_id,season_number,episode_number,watch_order desc
    ) current_scores group by media_type,tmdb_id
), reviews as (
    select media_type, tmdb_id, title_name, poster_path, release_date, rating, updated_at from public.posts
    where user_id=%(owner)s and season_number is null
      and (%(id)s::bigint is null or (media_type,tmdb_id)=(%(kind)s::text,%(id)s))
), titles as (
    select media_type,tmdb_id from public.saved_titles where user_id=%(owner)s
      and (%(id)s::bigint is null or (media_type,tmdb_id)=(%(kind)s::text,%(id)s))
    union select media_type,tmdb_id from latest
    union select media_type,tmdb_id from public.favorite_titles where user_id=%(owner)s
      and (%(id)s::bigint is null or (media_type,tmdb_id)=(%(kind)s::text,%(id)s))
    union select media_type,tmdb_id from reviews
    union select 'tv',tmdb_id from public.show_ratings where user_id=%(owner)s
      and (%(id)s::bigint is null or (%(kind)s='tv' and tmdb_id=%(id)s))
)
select t.media_type, t.tmdb_id as id, s.id as entry_id, s.status, s.updated_at,
       coalesce(s.queued_at, case when s.status='watchlist' then s.updated_at end) as queued_at,
       f.created_at as favorite_at, coalesce(m.name,f.name,r.title_name) as name,
       coalesce(m.poster_path,f.poster_path,r.poster_path) as poster_path, m.backdrop_path,
       coalesce(m.release_date,f.release_date,r.release_date) as release_date,
       m.name is null and (l.id is not null or s.id is not null) as needs_metadata,
       coalesce(l.plays,0) as plays, l.id as last_id,
       coalesce(sp.season_number,l.season_number) as season_number,
       coalesce(sp.episode_number,l.episode_number) as episode_number,
       coalesce(sp.watched,0)::bigint as season_watched, sp.runs as episode_runs,
       -- The cached release boundary only proves completeness for season one.
       -- Later seasons require the catalog's earlier season lengths as well.
       coalesce(m.check_after > statement_timestamp() and m.released_season=1
         and sp.first_through>=m.released_episode, false) as caught_up,
       l.activity as last_activity, l.watched_at as last_watched_at,
       coalesce(d.rating,c.score,r.rating*2)::float8 as rating,
       case when t.media_type='movie' then c.rating_id end as rating_id,
       case when t.media_type='tv' then coalesce(c.rated,0) else 0 end as rated_episodes,
       case when t.media_type='tv' then c.score::float8 end as episode_average,
       coalesce(d.updated_at,c.rated_at,r.updated_at) as rated_at,
       case when d.rating is not null then 'show' when c.score is not null then 'private'
            when r.rating is not null then 'review' end as rating_source
from titles t
left join latest l using(media_type,tmdb_id)
left join scores c using(media_type,tmdb_id)
left join reviews r using(media_type,tmdb_id)
left join season_progress sp on t.media_type='tv' and t.tmdb_id=sp.tmdb_id
left join public.show_ratings d on d.user_id=%(owner)s and t.media_type='tv' and d.tmdb_id=t.tmdb_id
left join public.saved_titles s on s.user_id=%(owner)s and (s.media_type,s.tmdb_id)=(t.media_type,t.tmdb_id)
left join public.favorite_titles f on f.user_id=%(owner)s and (f.media_type,f.tmdb_id)=(t.media_type,t.tmdb_id)
left join public.library_title_facts m on m.user_id=%(owner)s and (m.media_type,m.tmdb_id)=(t.media_type,t.tmdb_id)
order by greatest(l.activity,s.updated_at,f.created_at,r.updated_at,d.updated_at) desc,t.media_type,t.tmdb_id
limit %(limit)s offset %(offset)s
"""

TIMELINE = """
select w.id, w.media_type, w.tmdb_id, w.season_number, w.episode_number, w.episode_name, w.still_path,
       coalesce(w.minutes,m.minutes) as minutes, w.rating::float8 as rating, w.note, w.logged_at, w.watched_at,
       m.name, m.poster_path, m.backdrop_path, m.release_date,
       exists (select 1 from public.watch_events p where p.user_id=w.user_id
         and (p.media_type,p.tmdb_id)=(w.media_type,w.tmdb_id)
         and p.season_number is not distinct from w.season_number
         and p.episode_number is not distinct from w.episode_number
         and (coalesce(p.watched_at,p.logged_at),p.watch_order)<(coalesce(w.watched_at,w.logged_at),w.watch_order)
       ) as rewatch
from public.watch_events w left join public.library_title_facts m using(user_id,media_type,tmdb_id)
where w.user_id=%(owner)s and (%(kind)s::text is null or w.media_type=%(kind)s)
  and (%(id)s::bigint is null or w.tmdb_id=%(id)s)
  and (%(rated)s::boolean is null or (w.rating is not null)=%(rated)s)
  and (%(search)s='' or strpos(lower(concat_ws(' ',m.name,w.episode_name,
       case when w.media_type='tv' then concat('S',w.season_number,'E',w.episode_number) end)),lower(%(search)s))>0)
"""
ORDER = {
    "recent": "coalesce(w.watched_at,w.logged_at) desc,w.watch_order desc",
    "oldest": "coalesce(w.watched_at,w.logged_at),w.watch_order",
    "rating": "w.rating desc nulls last,w.watch_order desc",
    "name": "lower(m.name),w.watch_order desc",
}


def page(rows, limit, offset):
    return {"items": rows[:limit], "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/collection")
def collection(user: User, settings: Config, limit: int = Query(250, ge=1, le=500), offset: int = Query(0, ge=0),
               media_type: MediaType | None = None, tmdb_id: int | None = Query(None, gt=0, le=2147483647)):
    """Read a page, or just the affected movie or series after a change."""
    if (media_type is None) != (tmdb_id is None):
        raise APIError(422, "invalid_title", "Provide both a title ID and its type.")
    with journal(settings, user) as conn:
        rows = conn.execute(INDEX, {"owner": user.id, "limit": limit+1, "offset": offset,
                                    "kind": media_type, "id": tmdb_id}).fetchall()
    return page(rows, limit, offset)


@router.get("/watches")
def timeline(user: User, settings: Config, media_type: MediaType | None = None,
             tmdb_id: int | None = Query(None, gt=0), q: str = Query("", max_length=200),
             sort: Literal["recent","oldest","rating","name"] = "recent", rated: bool | None = None,
             limit: int = Query(30, ge=1, le=100), offset: int = Query(0, ge=0)):
    query = TIMELINE + " order by " + ORDER[sort] + " limit %(limit)s offset %(offset)s"
    with journal(settings, user) as conn:
        rows = conn.execute(query, {"owner": user.id, "kind": media_type, "id": tmdb_id, "rated": rated,
                                    "search": q.strip(), "limit": limit+1, "offset": offset}).fetchall()
    return page(rows, limit, offset)


class TitleRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    media_type: MediaType
    id: StrictInt = Field(gt=0, le=2147483647)


class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[TitleRef] = Field(min_length=1, max_length=16)


@router.put("/collection/metadata")
def missing_metadata(body: Batch, user: User, settings: Config):
    """Fill only missing metadata for older imports, without blocking the library read."""
    with journal(settings, user) as conn:
        missing = conn.execute("""
            select distinct k.media_type,k.tmdb_id
            from unnest(%s::text[],%s::bigint[]) k(media_type,tmdb_id)
            where (exists (select 1 from public.saved_titles s where s.user_id=%s
                           and (s.media_type,s.tmdb_id)=(k.media_type,k.tmdb_id))
              or exists (select 1 from public.watch_events w where w.user_id=%s
                           and (w.media_type,w.tmdb_id)=(k.media_type,k.tmdb_id)))
              and not exists (select 1 from public.library_title_facts f where f.user_id=%s
                           and (f.media_type,f.tmdb_id)=(k.media_type,k.tmdb_id))
            """, ([item.media_type for item in body.items], [item.id for item in body.items],
                  user.id, user.id, user.id)).fetchall()
    executor = get_catalog_executor()
    futures = [executor.submit(title_facts, row["media_type"], row["tmdb_id"]) for row in missing]
    done, pending = wait(futures, timeout=5)
    for task in pending:
        task.cancel()
    facts = []
    for task in done:
        try:
            facts.append(task.result())
        except APIError:
            continue
    if facts:
        with journal(settings, user) as conn:
            for item in sorted(facts, key=lambda row: (row["media_type"],row["id"])):
                save_facts(conn, user.id, item)
    return {"items": [{key: row[key] for key in ("media_type", "id", "name", "release_date", "poster_path",
                                                "backdrop_path")} for row in facts]}
