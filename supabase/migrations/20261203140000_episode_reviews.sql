alter table public.posts
  add column season_number integer,
  add column episode_number integer,
  add column episode_name text,
  add constraint posts_episode_scope check (
    (season_number is null and episode_number is null and episode_name is null)
    or (media_type = 'tv' and season_number is not null and season_number >= 0
        and episode_number is not null and episode_number > 0)
  ),
  drop constraint posts_user_title_unique,
  add constraint posts_user_title_unique
    unique nulls not distinct (user_id, media_type, tmdb_id, season_number, episode_number);

create index posts_episode_idx on public.posts (media_type, tmdb_id, season_number, episode_number);
