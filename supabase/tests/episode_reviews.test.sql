begin;
create extension if not exists pgtap with schema extensions;
select plan(7);
grant usage on schema extensions to odin_api;

insert into auth.users (id, email) values
 ('11111111-1111-4111-8111-111111111111', 'owner@example.test');
update public.profiles set setup_complete = true, visibility = 'public';
set local role odin_api;
select set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);

select lives_ok($$insert into public.posts
 (user_id, media_type, tmdb_id, title_name, rating, season_number, episode_number)
 values
 ('11111111-1111-4111-8111-111111111111', 'tv', 100, 'Show', 4, null, null),
 ('11111111-1111-4111-8111-111111111111', 'tv', 100, 'Show', 3, 0, 1),
 ('11111111-1111-4111-8111-111111111111', 'tv', 100, 'Show', 5, 1, 1),
 ('11111111-1111-4111-8111-111111111111', 'tv', 100, 'Show', 2, 1, 2)$$,
 'an author can review the show and multiple episodes independently');
select throws_ok($$insert into public.posts (user_id, media_type, tmdb_id, title_name, rating)
 values ('11111111-1111-4111-8111-111111111111', 'tv', 100, 'Show', 4)$$,
 '23505', null, 'a duplicate show review is rejected');
select throws_ok($$insert into public.posts
 (user_id, media_type, tmdb_id, title_name, rating, season_number, episode_number)
 values ('11111111-1111-4111-8111-111111111111', 'tv', 100, 'Show', 5, 1, 1)$$,
 '23505', null, 'a duplicate episode review is rejected');
select throws_ok($$insert into public.posts
 (user_id, media_type, tmdb_id, title_name, rating, season_number, episode_number)
 values ('11111111-1111-4111-8111-111111111111', 'movie', 101, 'Movie', 5, 1, 1)$$,
 '23514', null, 'movies cannot have episode reviews');
select throws_ok($$insert into public.posts
 (user_id, media_type, tmdb_id, title_name, rating, season_number, episode_number)
 values ('11111111-1111-4111-8111-111111111111', 'tv', 101, 'Show', 5, 1, null)$$,
 '23514', null, 'an episode review must have an episode number');
select throws_ok($$insert into public.posts
 (user_id, media_type, tmdb_id, title_name, rating, season_number, episode_number)
 values ('11111111-1111-4111-8111-111111111111', 'tv', 101, 'Show', 5, null, 1)$$,
 '23514', null, 'an episode review must have a season number');
select throws_ok($$insert into public.posts
 (user_id, media_type, tmdb_id, title_name, rating, season_number, episode_number)
 values ('11111111-1111-4111-8111-111111111111', 'tv', 101, 'Show', 5, 1, 0)$$,
 '23514', null, 'episode numbers must be positive');

select * from finish();
rollback;
