begin;
create extension if not exists pgtap with schema extensions;
select plan(17);
grant usage on schema extensions to odin_api;

insert into auth.users (id, email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'sharer@example.test'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'friend@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'other@example.test');
update public.profiles set setup_complete = true where user_id in (
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into public.follows (follower_id, followee_id, status) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'following'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'requested');

select ok(not has_table_privilege('anon', 'public.title_shares', 'SELECT'), 'anonymous sessions cannot read shares');
select ok(not has_column_privilege('authenticated', 'public.title_shares', 'sender_id', 'INSERT'), 'browser users cannot insert shares');
select ok(not has_table_privilege('odin_api', 'public.title_share_recipient_windows', 'UPDATE'), 'API role cannot clear the recipient cap');

set local role odin_api;
select set_config('app.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select throws_ok($$insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'movie', 42, 'Title')$$,
 '42501', null, 'a pending request does not make the pair friends');

update public.follows set status = 'following' where follower_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select lives_ok($$insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name, note)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'movie', 42, 'Title', 'Watch this')$$,
 'approved mutual follows can share');
select lives_ok($$insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'movie', 42, 'Title')
 on conflict do nothing$$, 'retries can skip a duplicate without sender read access');
select is((select count(*) from public.title_shares), 0::bigint, 'sender cannot read shares from the recipient inbox');
select throws_ok($$insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name)
 values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'movie', 43, 'Title')$$,
 '42501', null, 'caller cannot forge the sender');
select throws_ok($$insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'movie', 43, 'Title')$$,
 '42501', null, 'caller cannot send to a stranger');

select set_config('app.user_id', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
select is((select count(*) from public.title_shares), 0::bigint, 'third party cannot read a share');
delete from public.title_shares;
select set_config('app.user_id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
select is((select note from public.title_shares), 'Watch this', 'recipient can read the message');
select throws_ok($$update public.title_shares set note = 'Edited'$$, '42501', null, 'recipient cannot edit the message');
update public.title_shares set seen_at = now();
select is((select count(*) from public.title_shares where seen_at is not null), 1::bigint, 'recipient can mark a share seen');
delete from public.title_shares;
select is((select count(*) from public.title_shares), 0::bigint, 'recipient can dismiss a share');

select set_config('app.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select lives_ok($$insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name)
 select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'tv', id, 'Title'
 from generate_series(1, 9) id$$, 'the first ten shares fit the recipient window');
select throws_ok($$insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'tv', 10, 'Title')$$,
 'P0001', 'Title share recipient limit reached', 'dismissing a share does not restore the sender quota');
delete from public.follows where follower_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select throws_ok($$insert into public.title_shares (sender_id, recipient_id, media_type, tmdb_id, title_name)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'tv', 10, 'Title')$$,
 '42501', null, 'unfollowing removes the ability to send');

select * from finish();
rollback;
