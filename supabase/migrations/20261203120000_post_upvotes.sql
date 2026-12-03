create table public.post_upvotes (
  post_id uuid not null references public.posts(id) on delete cascade,
  voter_id uuid not null references public.profiles(user_id) on delete cascade,
  primary key (post_id, voter_id)
);

create index post_upvotes_voter_idx on public.post_upvotes (voter_id);

alter table public.post_upvotes enable row level security;
alter table public.post_upvotes force row level security;
revoke all on public.post_upvotes from public, anon, authenticated, service_role;
grant select, insert on public.post_upvotes to odin_api;

create policy post_upvotes_select_visible on public.post_upvotes for select to odin_api
  using (exists (select 1 from public.posts where id = post_id));

create policy post_upvotes_insert_own on public.post_upvotes for insert to odin_api
  with check (
    voter_id = nullif(current_setting('app.user_id', true), '')::uuid
    and exists (
      select 1 from public.posts post
      join public.profiles author on author.user_id = post.user_id
      where post.id = post_id and author.visibility = 'public'
    )
  );
