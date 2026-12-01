-- Read recent recommendation seeds in ranking order for one owner.
create index posts_recommendation_recent_idx
  on public.posts (user_id, updated_at desc, id desc);

create index favorite_titles_recommendation_recent_idx
  on public.favorite_titles (user_id, created_at desc, media_type, tmdb_id);

create index saved_titles_recommendation_recent_idx
  on public.saved_titles (user_id, status, updated_at desc, media_type desc, tmdb_id desc)
  where status in ('watched', 'completed', 'watchlist', 'dropped');
