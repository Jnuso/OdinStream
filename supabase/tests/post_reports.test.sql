begin;
create extension if not exists pgtap with schema extensions;
select plan(8);
grant usage on schema extensions to odin_api;

insert into auth.users (id, email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'reporter@example.test'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'public-author@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'private-author@example.test');
update public.profiles set setup_complete = true;
update public.profiles set visibility = 'public' where user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
insert into public.posts (id, user_id, media_type, tmdb_id, title_name, rating) values
 ('11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'movie', 41, 'Public post', 4),
 ('22222222-2222-4222-8222-222222222222', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'movie', 42, 'Private post', 4),
 ('33333333-3333-4333-8333-333333333333', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'movie', 43, 'Own post', 4);

select ok(not has_column_privilege('authenticated', 'public.post_reports', 'post_id', 'INSERT'), 'browser role cannot report directly');
select ok(not has_table_privilege('odin_api', 'public.post_reports', 'SELECT'), 'application role cannot read reports');
set local role odin_api;
select set_config('app.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select lives_ok($$insert into public.post_reports (post_id, reporter_id) values
 ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$, 'viewer can report a visible post');
select lives_ok($$insert into public.post_reports (post_id, reporter_id) values
 ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') on conflict do nothing$$, 'retry is idempotent');
select throws_ok($$insert into public.post_reports (post_id, reporter_id) values
 ('22222222-2222-4222-8222-222222222222', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$,
 '42501', null, 'invisible private post cannot be reported');
select throws_ok($$insert into public.post_reports (post_id, reporter_id) values
 ('33333333-3333-4333-8333-333333333333', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$,
 '42501', null, 'viewer cannot report their own post');
select throws_ok($$insert into public.post_reports (post_id, reporter_id) values
 ('11111111-1111-4111-8111-111111111111', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')$$,
 '42501', null, 'viewer cannot report as another account');
reset role;
select is((select count(*) from public.post_reports where post_id = '11111111-1111-4111-8111-111111111111'),
 1::bigint, 'one report persists after retry');
select * from finish();
rollback;
