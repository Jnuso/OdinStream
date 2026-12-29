-- Reuse the release boundary verified when a viewer logs a TV episode.
-- An expired check cannot hide a new season. It falls back to the live catalog.
alter table public.library_title_facts
  add column released_season integer check (released_season > 0),
  add column released_episode integer check (released_episode > 0),
  add column check_after timestamptz,
  add constraint tv_release_boundary check (
    (released_season is null and released_episode is null and check_after is null)
    or (media_type = 'tv' and released_season is not null and released_episode is not null
        and check_after is not null)
  );
grant update (released_season, released_episode, check_after) on public.library_title_facts to odin_api;
