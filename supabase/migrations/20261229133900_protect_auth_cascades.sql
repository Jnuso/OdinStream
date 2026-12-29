-- A cascading delete initiated by Supabase Auth can enqueue a trigger as
-- the table owner, then run it as supabase_auth_admin. Auth already cascades
-- watch_events. Restrict the legacy unmark operation at execution time.
create or replace function public.mirror_episode_flag() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if current_user = 'odin_api' then
      delete from public.watch_events where user_id = old.user_id and media_type = 'tv'
        and tmdb_id = old.tmdb_id and season_number = old.season_number and episode_number = old.episode_number
        and legacy and rating is null and note is null;
    end if;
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
