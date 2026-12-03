begin;
create extension if not exists pgtap with schema extensions;
select plan(9);
grant usage on schema extensions to odin_api;

insert into auth.users (id, email) values
 ('11111111-1111-4111-8111-111111111111', 'owner@example.test'),
 ('22222222-2222-4222-8222-222222222222', 'voter@example.test');
update public.profiles set setup_complete = true, visibility = 'public';
insert into public.posts (id, user_id, media_type, tmdb_id, title_name, rating)
 values ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111',
         'movie', 100, 'Title', 4);

set local role odin_api;
select set_config('app.user_id', '22222222-2222-4222-8222-222222222222', true);
select lives_ok($$insert into public.post_upvotes values
 ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222')
 on conflict do nothing$$, 'a user can upvote a public post');
select lives_ok($$insert into public.post_upvotes values
 ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222')
 on conflict do nothing$$, 'the same vote can be safely retried');
select throws_ok($$insert into public.post_upvotes values
 ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111')$$,
 '42501', null, 'a user cannot vote on behalf of another account');

select set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);
select is((select count(*) from public.post_upvotes), 1::bigint, 'another viewer sees one vote');
delete from public.post_upvotes where voter_id = '22222222-2222-4222-8222-222222222222';
select is((select count(*) from public.post_upvotes), 1::bigint, 'a viewer cannot remove another account vote');

select set_config('app.user_id', '22222222-2222-4222-8222-222222222222', true);
delete from public.post_upvotes where voter_id = '22222222-2222-4222-8222-222222222222';
select is((select count(*) from public.post_upvotes), 0::bigint, 'a viewer can remove their own vote');
select lives_ok($$insert into public.post_upvotes values
 ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222')$$,
 'a viewer can vote again after removing their vote');

select set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);
update public.profiles set visibility = 'private' where user_id = '11111111-1111-4111-8111-111111111111';
select set_config('app.user_id', '22222222-2222-4222-8222-222222222222', true);
select is((select count(*) from public.post_upvotes), 0::bigint, 'votes on inaccessible posts are hidden');
select throws_ok($$insert into public.post_upvotes values
 ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222')
 on conflict do nothing$$, '42501', null, 'a private post cannot receive votes');
select * from finish();
rollback;
