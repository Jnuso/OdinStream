begin;
create extension if not exists pgtap with schema extensions;
select plan(24);
grant usage on schema extensions to odin_api;

insert into auth.users (id, email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'sender@example.test'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'friend@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'other@example.test');
update public.profiles set setup_complete = true where user_id in (
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
insert into public.follows (follower_id, followee_id, status) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'following'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'requested'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'following');

select ok(not has_table_privilege('anon', 'public.messages', 'SELECT'), 'anonymous sessions cannot read messages');
select ok(not has_table_privilege('authenticated', 'public.messages', 'SELECT'), 'browser sessions cannot read messages directly');
select ok(not has_table_privilege('odin_api', 'public.messages', 'DELETE'), 'the API cannot delete chat history');
select ok(not has_column_privilege('odin_api', 'public.messages', 'body', 'UPDATE'), 'the API cannot edit a sent message');
select ok(not has_table_privilege('odin_api', 'public.message_recipient_windows', 'UPDATE'), 'the API cannot clear the send quota');

set local role odin_api;
select set_config('app.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select throws_ok($$insert into public.messages (sender_id, recipient_id, body)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Hi')$$,
 '42501', null, 'a pending follow request does not make the pair friends');

reset role;
update public.follows set status = 'following' where follower_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
set local role odin_api;
select set_config('app.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select lives_ok($$insert into public.messages (sender_id, recipient_id, body)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Have you seen this?')$$,
 'friends can send text');
select lives_ok($$insert into public.messages (sender_id, recipient_id, media_type, tmdb_id, title_name, poster_path)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'movie', 42, 'Title', '/p.jpg')$$,
 'friends can send a movie without text');
select lives_ok($$insert into public.messages (sender_id, recipient_id, body, media_type, tmdb_id, title_name,
   season_number, episode_number, episode_name)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'This one', 'tv', 1396,
   'Breaking Bad', 2, 3, 'Bit by a Dead Bee')$$,
 'friends can send an episode with a note');
select throws_ok($$insert into public.messages (sender_id, recipient_id, media_type, tmdb_id, title_name,
   season_number, episode_number)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'movie', 42, 'Title', 1, 1)$$,
 '23514', null, 'episodes belong only to shows');
select throws_ok($$insert into public.messages (sender_id, recipient_id)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')$$,
 '23514', null, 'a message needs text or a title');
select throws_ok($$insert into public.messages (sender_id, recipient_id, body)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '   ')$$,
 '23514', null, 'blank text is not a message');
select throws_ok($$insert into public.messages (sender_id, recipient_id, body)
 values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Forged')$$,
 '42501', null, 'the caller cannot forge the sender');
select throws_ok($$insert into public.messages (sender_id, recipient_id, body)
 values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Hi')$$,
 '42501', null, 'following someone who does not follow back is not enough');
select is((select count(*) from public.messages), 3::bigint, 'the sender reads their sent history');
select is((select count(*) from public.messages m where m.read_at is null), 3::bigint, 'new messages start unread');
update public.messages set read_at = now();
select is((select count(*) from public.messages m where m.read_at is not null), 0::bigint,
  'the sender cannot mark their own messages read');

select set_config('app.user_id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
select is((select count(*) from public.messages), 3::bigint, 'the recipient reads the conversation');
update public.messages set read_at = now();
select is((select count(*) from public.messages m where m.read_at is not null), 3::bigint,
  'the recipient marks messages read');

select set_config('app.user_id', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
select is((select count(*) from public.messages), 0::bigint, 'other people cannot read the conversation');

-- History survives an unfollow, but sending needs the friendship again.
select set_config('app.user_id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
delete from public.follows where follower_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select is((select count(*) from public.messages), 3::bigint, 'history stays after an unfollow');
select throws_ok($$insert into public.messages (sender_id, recipient_id, body)
 values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Still there?')$$,
 '42501', null, 'former friends cannot send new messages');

-- A block hides the conversation from both people.
insert into public.profile_safety (viewer_id, target_id, kind)
 values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'block');
select is((select count(*) from public.messages), 0::bigint, 'the blocker no longer sees the conversation');
select set_config('app.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select is((select count(*) from public.messages), 0::bigint, 'the blocked person no longer sees the conversation');

select * from finish();
rollback;
