-- A title can be queued for another watch without losing its existing progress.
alter table public.saved_titles add column queued_at timestamptz;

-- The journal is independent of saved_titles and public reviews. A retry reuses
-- the same event id. Two real viewings of the same episode have different ids.
create table public.watch_events (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  media_type text not null check (media_type in ('movie', 'tv')),
  tmdb_id bigint not null check (tmdb_id > 0),
  season_number integer,
  episode_number integer,
  episode_name text,
  still_path text,
  minutes integer check (minutes > 0),
  watched_at timestamptz,
  logged_at timestamptz not null default statement_timestamp(),
  watch_order bigint not null default nextval('public.watched_episode_order_seq'),
  rating numeric check (rating between 1 and 10 and rating = round(rating, 1)),
  note text check (length(note) <= 2000),
  prior_status text check (prior_status in ('watchlist','watching','watched','paused','dropped','completed')),
  prior_queue timestamptz,
  legacy boolean not null default false,
  primary key (user_id, id),
  check ((media_type = 'movie' and season_number is null and episode_number is null)
      or (media_type = 'tv' and season_number is not null and season_number >= 0
          and episode_number is not null and episode_number > 0))
);

create index watch_events_title_idx on public.watch_events
  (user_id, media_type, tmdb_id, season_number, episode_number, watch_order desc);
create index watch_events_timeline_idx on public.watch_events
  (user_id, (coalesce(watched_at, logged_at)) desc, watch_order desc);
create index watch_events_ratings_idx on public.watch_events
  (user_id, media_type, tmdb_id, season_number, episode_number, watch_order desc) where rating is not null;

-- One catalog snapshot per title keeps Library and Statistics independent of
-- a TMDB round trip for every play. Only server-verified fields are accepted.
create table public.library_title_facts (
  user_id uuid not null references auth.users(id) on delete cascade,
  media_type text not null check (media_type in ('movie','tv')),
  tmdb_id bigint not null check (tmdb_id > 0),
  name text not null,
  poster_path text,
  backdrop_path text,
  release_date text,
  genre text,
  minutes integer check (minutes > 0),
  actors jsonb not null default '[]' check (jsonb_typeof(actors) = 'array'),
  primary key (user_id, media_type, tmdb_id)
);

-- Movie flags record when the flag changed, not a known viewing date. Do
-- not count them in that month's statistics. Never invent episodes for a
-- completed series whose episode history wasn't recorded.
insert into public.watch_events (user_id, media_type, tmdb_id, logged_at, legacy)
  select user_id, media_type, tmdb_id, updated_at, true from public.saved_titles
  where media_type = 'movie' and status = 'watched';
insert into public.watch_events (user_id, media_type, tmdb_id, season_number, episode_number,
                                  watched_at, logged_at, watch_order, legacy)
  select user_id, 'tv', tmdb_id, season_number, episode_number, watched_at, watched_at, watch_order, true
  from public.watched_episodes;

alter table public.watch_events enable row level security;
alter table public.watch_events force row level security;
alter table public.library_title_facts enable row level security;
alter table public.library_title_facts force row level security;
revoke all on public.watch_events, public.library_title_facts from public, anon, authenticated;
grant select, insert, delete on public.watch_events to odin_api;
grant update (rating, note, watched_at) on public.watch_events to odin_api;
grant select, insert on public.library_title_facts to odin_api;
grant update (name, poster_path, backdrop_path, release_date, genre, minutes, actors)
  on public.library_title_facts to odin_api;
create policy watches_own on public.watch_events for all to odin_api
  using (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  with check (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
create policy facts_own on public.library_title_facts for all to odin_api
  using (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  with check (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

-- Keep imports and older clients compatible. Their idempotent progress
-- operations must not manufacture additional plays or erase deliberate rewatches.
create function public.mirror_movie_flag() returns trigger language plpgsql set search_path = '' as $$
begin
  insert into public.watch_events (user_id, media_type, tmdb_id, logged_at, legacy)
    select new.user_id, 'movie', new.tmdb_id, new.updated_at, true
    where not exists (select 1 from public.watch_events where user_id = new.user_id
                      and media_type = 'movie' and tmdb_id = new.tmdb_id);
  return new;
end;
$$;
create trigger mirror_movie_flag after insert or update of status on public.saved_titles
  for each row when (new.media_type = 'movie' and new.status = 'watched')
  execute function public.mirror_movie_flag();

create function public.mirror_episode_flag() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    delete from public.watch_events where user_id = old.user_id and media_type = 'tv'
      and tmdb_id = old.tmdb_id and season_number = old.season_number and episode_number = old.episode_number
      and legacy and rating is null and note is null;
    return old;
  end if;
  insert into public.watch_events (user_id, media_type, tmdb_id, season_number, episode_number,
                                   watched_at, watch_order, legacy)
    select new.user_id, 'tv', new.tmdb_id, new.season_number, new.episode_number,
           new.watched_at, new.watch_order, true
    where not exists (select 1 from public.watch_events where user_id = new.user_id and media_type = 'tv'
                      and tmdb_id = new.tmdb_id and season_number = new.season_number
                      and episode_number = new.episode_number);
  return new;
end;
$$;
create trigger mirror_episode_flag after insert or delete on public.watched_episodes
  for each row execute function public.mirror_episode_flag();
revoke all on function public.mirror_movie_flag(), public.mirror_episode_flag() from public, anon, authenticated;
