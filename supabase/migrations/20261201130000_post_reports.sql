create table public.post_reports (
  post_id uuid not null references public.posts(id) on delete cascade,
  reporter_id uuid not null references public.profiles(user_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, reporter_id)
);

create index post_reports_reporter_idx on public.post_reports (reporter_id);

alter table public.post_reports enable row level security;
alter table public.post_reports force row level security;
revoke all on public.post_reports from public, anon, authenticated, service_role;
grant insert (post_id, reporter_id) on public.post_reports to odin_api;

create policy post_reports_insert_visible on public.post_reports for insert to odin_api
  with check (
    reporter_id = nullif(current_setting('app.user_id', true), '')::uuid
    and exists (
      select 1 from public.posts p
      where p.id = post_reports.post_id and p.user_id <> post_reports.reporter_id
    )
  );
