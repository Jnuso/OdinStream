create table public.title_shares (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(user_id) on delete cascade,
  recipient_id uuid not null references public.profiles(user_id) on delete cascade,
  media_type text not null check (media_type in ('movie', 'tv')),
  tmdb_id bigint not null check (tmdb_id > 0),
  title_name text not null check (length(btrim(title_name)) between 1 and 200),
  poster_path text,
  release_date text,
  note text check (note is null or length(note) <= 280),
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  constraint shares_no_self check (sender_id <> recipient_id),
  constraint shares_unique unique (sender_id, recipient_id, media_type, tmdb_id)
);

create index title_shares_inbox_idx on public.title_shares (recipient_id, created_at desc, id desc);
create index title_shares_unseen_idx on public.title_shares (recipient_id, created_at desc, id desc)
  where seen_at is null;

alter table public.title_shares enable row level security;
alter table public.title_shares force row level security;
revoke all on public.title_shares from public, anon, authenticated, service_role;
grant select, delete on public.title_shares to odin_api;
grant insert (sender_id, recipient_id, media_type, tmdb_id, title_name, poster_path, release_date, note)
  on public.title_shares to odin_api;
grant update (seen_at) on public.title_shares to odin_api;

create policy title_shares_insert_mutual on public.title_shares for insert to odin_api with check (
  sender_id = nullif(current_setting('app.user_id', true), '')::uuid
  and exists (select 1 from public.profiles p where p.user_id = recipient_id and p.setup_complete)
  and exists (select 1 from public.profiles p where p.user_id = sender_id and p.setup_complete)
  and exists (select 1 from public.follows f
    where f.follower_id = sender_id and f.followee_id = recipient_id and f.status = 'following')
  and exists (select 1 from public.follows f
    where f.follower_id = recipient_id and f.followee_id = sender_id and f.status = 'following')
);
create policy title_shares_select_recipient on public.title_shares for select to odin_api using (
  recipient_id = nullif(current_setting('app.user_id', true), '')::uuid
);
create policy title_shares_update_recipient on public.title_shares for update to odin_api using (
  recipient_id = nullif(current_setting('app.user_id', true), '')::uuid
) with check (recipient_id = nullif(current_setting('app.user_id', true), '')::uuid);
create policy title_shares_delete_recipient on public.title_shares for delete to odin_api using (
  recipient_id = nullif(current_setting('app.user_id', true), '')::uuid
);

-- Keep the send quota after inbox deletion. An after-insert trigger counts only new shares.
create table public.title_share_recipient_windows (
  sender_id uuid not null references public.profiles(user_id) on delete cascade,
  recipient_id uuid not null references public.profiles(user_id) on delete cascade,
  started_at timestamptz not null,
  sent int not null check (sent between 1 and 10),
  primary key (sender_id, recipient_id)
);
create index title_share_windows_recipient_idx on public.title_share_recipient_windows (recipient_id);
alter table public.title_share_recipient_windows enable row level security;
revoke all on public.title_share_recipient_windows from public, anon, authenticated, service_role, odin_api;

create function public.count_title_share_for_recipient() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  sent_at timestamptz := statement_timestamp();
begin
  insert into public.title_share_recipient_windows as quota (sender_id, recipient_id, started_at, sent)
    values (new.sender_id, new.recipient_id, sent_at, 1)
  on conflict (sender_id, recipient_id) do update set
    started_at = case when quota.started_at <= sent_at - interval '1 hour' then sent_at else quota.started_at end,
    sent = case when quota.started_at <= sent_at - interval '1 hour' then 1 else quota.sent + 1 end
  where quota.started_at <= sent_at - interval '1 hour' or quota.sent < 10;
  if not found then
    raise exception 'Title share recipient limit reached' using constraint = 'title_share_recipient_rate';
  end if;
  return new;
end;
$$;
revoke all on function public.count_title_share_for_recipient() from public, anon, authenticated, service_role, odin_api;
create trigger count_title_share_for_recipient after insert on public.title_shares
  for each row execute function public.count_title_share_for_recipient();
