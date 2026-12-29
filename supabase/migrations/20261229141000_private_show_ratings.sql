-- A direct series rating is an opinion, not a viewing. Never mark episodes
-- watched as a side effect or overwrite the rating on an individual play.
create table public.show_ratings (
  user_id uuid not null references auth.users(id) on delete cascade,
  tmdb_id bigint not null check (tmdb_id > 0),
  rating numeric not null check (rating between 1 and 10 and rating = round(rating, 1)),
  updated_at timestamptz not null default statement_timestamp(),
  primary key (user_id, tmdb_id)
);

alter table public.show_ratings enable row level security;
alter table public.show_ratings force row level security;
revoke all on public.show_ratings from public, anon, authenticated;
grant select, insert, delete on public.show_ratings to odin_api;
grant update (rating, updated_at) on public.show_ratings to odin_api;
create policy show_ratings_own on public.show_ratings for all to odin_api
  using (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  with check (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
