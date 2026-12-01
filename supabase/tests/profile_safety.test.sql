begin;
create extension if not exists pgtap with schema extensions;
select plan(13);
grant usage on schema extensions to odin_api;

insert into auth.users (id, email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'viewer@example.test'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'friend@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'other@example.test');
update public.profiles set setup_complete = true, visibility = 'public';
insert into public.follows (follower_id, followee_id) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
insert into public.posts (user_id, media_type, tmdb_id, title_name, rating) values
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'movie', 42, 'Post by friend', 4);
insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name) values
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'movie', 42, 'Share from friend');

select ok(not has_table_privilege('authenticated', 'public.profile_safety', 'INSERT'), 'browser role has no direct access');
set local role odin_api;
select set_config('app.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
insert into public.profile_safety (viewer_id, target_id, kind) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'mute');
select is((select count(*) from public.title_shares), 0::bigint, 'mute hides incoming shares');
select is((select count(*) from public.follows), 2::bigint, 'mute keeps the mutual follow');
select is((select count(*) from public.posts where tmdb_id = 42), 1::bigint, 'muted author remains available outside the feed');
select set_config('app.hide_muted_posts', 'true', true);
select is((select count(*) from public.posts where tmdb_id = 42), 0::bigint, 'feed excludes muted author');
select set_config('app.hide_muted_posts', 'false', true);

insert into public.profile_safety (viewer_id, target_id, kind) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'block');
select is((select count(*) from public.follows), 0::bigint, 'block removes both follows');
select is((select count(*) from public.posts where tmdb_id = 42), 0::bigint, 'blocked post is hidden');
select is((select count(*) from public.viewer_safety_list()), 2::bigint, 'viewer can manage both controls');
select is((select count(*) from public.profiles where user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  0::bigint, 'viewer cannot read the blocked profile');

select set_config('app.user_id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
select is((select count(*) from public.viewer_safety_list()), 0::bigint, 'other viewer cannot read who set a control');
select is((select count(*) from public.profiles where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  0::bigint, 'blocked viewer cannot read the original profile');
select throws_ok($$insert into public.follows (follower_id, followee_id) values
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$,
 '42501', 'Profile unavailable', 'blocked viewer cannot re-follow');
select set_config('app.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
delete from public.profile_safety where kind = 'block';
select is((select count(*) from public.follows), 0::bigint, 'unblock does not restore mutual follows');

select * from finish();
rollback;
