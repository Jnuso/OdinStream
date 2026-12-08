begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

insert into public.movielens_neighbors values ('test-model', 100, 101, 0.8, 12);

select ok(has_table_privilege('odin_api', 'public.movielens_neighbors', 'SELECT'), 'API may read scores');
select ok(not has_table_privilege('odin_api', 'public.movielens_neighbors', 'INSERT'), 'API cannot insert scores');
select ok(not has_table_privilege('anon', 'public.movielens_neighbors', 'SELECT'), 'anonymous clients cannot read scores');
select ok(not has_table_privilege('authenticated', 'public.movielens_neighbors', 'SELECT'), 'signed-in clients cannot read scores');
select throws_ok($$insert into public.movielens_neighbors values ('test-model', 100, 100, 0.8, 12)$$,
  '23514', null, 'self-neighbors are rejected');
select * from finish();
rollback;
