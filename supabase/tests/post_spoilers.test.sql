begin;
create extension if not exists pgtap with schema extensions;
select plan(5);
grant usage on schema extensions to odin_api;
insert into auth.users (id, email) values
 ('11111111-1111-4111-8111-111111111111', 'owner@example.test');
update public.profiles set setup_complete = true, visibility = 'public';
set local role odin_api;
select set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);
select lives_ok($$insert into public.posts (user_id, media_type, tmdb_id, title_name, rating, review)
 values ('11111111-1111-4111-8111-111111111111', 'movie', 100, 'Title', 4, 'No spoiler flag given')$$,
 'posts default to no spoiler');
select is((select spoiler from public.posts where tmdb_id = 100), false, 'spoiler defaults to false');
select lives_ok($$insert into public.posts (user_id, media_type, tmdb_id, title_name, rating, review, spoiler)
 values ('11111111-1111-4111-8111-111111111111', 'movie', 101, 'Title', 4, 'The twist is...', true)$$,
 'a review can be marked as a spoiler');
select throws_ok($$insert into public.posts (user_id, media_type, tmdb_id, title_name, rating, spoiler)
 values ('11111111-1111-4111-8111-111111111111', 'movie', 102, 'Title', 4, true)$$,
 '23514', null, 'a rating without a review cannot be marked as a spoiler');
select lives_ok($$update public.posts set spoiler = false where tmdb_id = 101$$, 'owner can remove the spoiler mark');
select * from finish();
rollback;
