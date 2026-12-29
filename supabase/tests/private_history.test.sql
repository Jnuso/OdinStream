begin;
create extension if not exists pgtap with schema extensions;
select plan(26);
grant usage on schema extensions to odin_api;

insert into auth.users (id, email) values
  ('aaaa1111-1111-4111-8111-111111111111','journal-a@example.test'),
  ('bbbb2222-2222-4222-8222-222222222222','journal-b@example.test');
select ok(not has_table_privilege('authenticated', 'public.watch_events', 'SELECT'), 'browser cannot read plays');
select ok(not has_table_privilege('anon', 'public.library_title_facts', 'SELECT'), 'browser cannot read title facts');
select ok(not has_table_privilege('authenticated', 'public.show_ratings', 'SELECT'), 'browser cannot read show scores');
select ok(not has_column_privilege('odin_api','public.watch_events','user_id','UPDATE'), 'cannot reassign a watch');
select is((select count(*) from pg_class where oid in ('public.watch_events'::regclass,
   'public.library_title_facts'::regclass) and relrowsecurity and relforcerowsecurity), 2::bigint, 'RLS forced');

set local role odin_api;
select set_config('app.user_id','aaaa1111-1111-4111-8111-111111111111',true);
insert into public.saved_titles (user_id, media_type, tmdb_id, status)
  values ('aaaa1111-1111-4111-8111-111111111111','movie',42,'watched');
update public.saved_titles set status = 'watched';
select is((select count(*) from public.watch_events where watched_at is null), 1::bigint,
          'legacy movie flag creates one undated watch');
insert into public.watched_episodes (user_id, tmdb_id, season_number, episode_number)
  values ('aaaa1111-1111-4111-8111-111111111111',42,1,3);
select is((select count(*) from public.watch_events), 2::bigint, 'old progress API also records one episode');
select lives_ok($$insert into public.watch_events (user_id,media_type,tmdb_id,season_number,episode_number,rating,note)
  values ('aaaa1111-1111-4111-8111-111111111111','tv',42,1,3,8.3,'private note')$$, 'rewatches have independent scores');
select is((select count(*) from public.watch_events where media_type='tv'), 2::bigint,'two plays of one episode');
select throws_ok($$insert into public.watch_events (user_id,media_type,tmdb_id)
  values ('aaaa1111-1111-4111-8111-111111111111','tv',42)$$,'23514',null,'series flags cannot invent a play');
select throws_ok($$insert into public.watch_events (user_id,media_type,tmdb_id,episode_number)
  values ('aaaa1111-1111-4111-8111-111111111111','movie',42,3)$$,'23514',null,'no episodes on movies');
select throws_ok($$update public.watch_events set rating=10.1$$,'23514',null,'rating capped at ten');
select throws_ok($$update public.watch_events set rating=8.24$$,'23514',null,'one decimal precision');
select throws_ok($$insert into public.watch_events (user_id,media_type,tmdb_id)
  values ('bbbb2222-2222-4222-8222-222222222222','movie',42)$$,'42501',null,'cannot log for someone else');
insert into public.library_title_facts (user_id,media_type,tmdb_id,name)
  values ('aaaa1111-1111-4111-8111-111111111111','movie',42,'Test movie');
delete from public.saved_titles;
select is((select count(*) from public.watch_events), 3::bigint, 'removing saved title preserves history');
insert into public.show_ratings (user_id,tmdb_id,rating)
  values ('aaaa1111-1111-4111-8111-111111111111',42,6.2);
select throws_ok($$update public.show_ratings set rating=6.25$$,'23514',null,'series ratings use one decimal');
select throws_ok($$insert into public.show_ratings (user_id,tmdb_id,rating)
  values ('bbbb2222-2222-4222-8222-222222222222',42,8)$$,'42501',null,'cannot rate on behalf of someone else');

select set_config('app.user_id','bbbb2222-2222-4222-8222-222222222222',true);
select is((select count(*) from public.watch_events), 0::bigint, 'other account cannot see watches or notes');
select is((select count(*) from public.library_title_facts), 0::bigint, 'catalog snapshots are owner scoped');
select is((select count(*) from public.show_ratings), 0::bigint, 'direct ratings are private');
delete from public.show_ratings;
delete from public.watch_events;
select set_config('app.user_id','aaaa1111-1111-4111-8111-111111111111',true);
select is((select count(*) from public.watch_events), 3::bigint, 'owner history survives other account deletion attempt');
select is((select rating from public.show_ratings), 6.2::numeric, 'other account cannot remove direct scores');
delete from public.watched_episodes;
select is((select note from public.watch_events where media_type='tv'),'private note','legacy unmark preserves rewatch');
reset role;
delete from auth.users where id='aaaa1111-1111-4111-8111-111111111111';
select is((select count(*) from public.watch_events where user_id='aaaa1111-1111-4111-8111-111111111111'),0::bigint,
          'account deletion removes plays');
select is((select count(*) from public.library_title_facts where user_id='aaaa1111-1111-4111-8111-111111111111'),0::bigint,
          'account deletion removes snapshots');
select is((select count(*) from public.show_ratings where user_id='aaaa1111-1111-4111-8111-111111111111'),0::bigint,
          'account deletion removes show scores');
select * from finish();
rollback;
