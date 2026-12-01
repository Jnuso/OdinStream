begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select ok(
  pg_get_indexdef(to_regclass('public.posts_recommendation_recent_idx'))
    like '% (user_id, updated_at DESC, id DESC)',
  'recent review seeds use an owner-filtered index in update order'
);

select ok(
  pg_get_indexdef(to_regclass('public.favorite_titles_recommendation_recent_idx'))
    like '% (user_id, created_at DESC, media_type, tmdb_id)',
  'favorite seeds use an owner-filtered index in creation order'
);

select ok(
  pg_get_indexdef(to_regclass('public.saved_titles_recommendation_recent_idx'))
    like '% (user_id, status, updated_at DESC, media_type DESC, tmdb_id DESC) WHERE %',
  'saved-title seeds use a partial index ordered by status and recency'
);

select * from finish();
rollback;
