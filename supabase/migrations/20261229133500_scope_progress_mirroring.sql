-- Saved-title RLS and progress writes remain usable independently. Mirror
-- progress only for callers already authorized to maintain the journal.
create or replace trigger mirror_movie_flag after insert or update of status on public.saved_titles
  for each row when (new.media_type = 'movie' and new.status = 'watched'
    and has_table_privilege(current_user, 'public.watch_events', 'INSERT'))
  execute function public.mirror_movie_flag();
create or replace trigger mirror_episode_flag after insert or delete on public.watched_episodes
  for each row when (has_table_privilege(current_user, 'public.watch_events', 'INSERT')
    and has_table_privilege(current_user, 'public.watch_events', 'DELETE'))
  execute function public.mirror_episode_flag();
