-- Private messages between friends (people who follow each other). A message carries text,
-- an attached movie, show or episode, or both. History stays readable after an unfollow;
-- sending needs a current mutual follow, and a block hides the whole conversation.
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(user_id) on delete cascade,
  recipient_id uuid not null references public.profiles(user_id) on delete cascade,
  body text check (body is null or length(btrim(body)) between 1 and 2000),
  media_type text check (media_type in ('movie', 'tv')),
  tmdb_id bigint check (tmdb_id > 0),
  title_name text check (title_name is null or length(btrim(title_name)) between 1 and 200),
  poster_path text,
  release_date text,
  season_number integer check (season_number >= 0),
  episode_number integer check (episode_number > 0),
  episode_name text check (episode_name is null or length(episode_name) <= 200),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint messages_no_self check (sender_id <> recipient_id),
  constraint messages_has_content check (body is not null or tmdb_id is not null),
  constraint messages_title_complete check (
    (media_type is null and tmdb_id is null and title_name is null and poster_path is null and release_date is null)
    or (media_type is not null and tmdb_id is not null and title_name is not null)
  ),
  constraint messages_episode_scope check (
    (season_number is null and episode_number is null and episode_name is null)
    or (media_type = 'tv' and season_number is not null and episode_number is not null)
  )
);

-- One index serves a conversation in either direction, newest first.
create index messages_conversation_idx on public.messages
  (least(sender_id, recipient_id), greatest(sender_id, recipient_id), created_at desc, id desc);
create index messages_unread_idx on public.messages (recipient_id, sender_id) where read_at is null;
create index messages_sender_idx on public.messages (sender_id, created_at desc);

alter table public.messages enable row level security;
alter table public.messages force row level security;
revoke all on public.messages from public, anon, authenticated, service_role;
grant select on public.messages to odin_api;
grant insert (sender_id, recipient_id, body, media_type, tmdb_id, title_name, poster_path, release_date,
  season_number, episode_number, episode_name) on public.messages to odin_api;
grant update (read_at) on public.messages to odin_api;

create policy messages_insert_friends on public.messages for insert to odin_api with check (
  sender_id = nullif(current_setting('app.user_id', true), '')::uuid
  and exists (select 1 from public.profiles p where p.user_id = recipient_id and p.setup_complete)
  and exists (select 1 from public.profiles p where p.user_id = sender_id and p.setup_complete)
  and exists (select 1 from public.follows f
    where f.follower_id = sender_id and f.followee_id = recipient_id and f.status = 'following')
  and exists (select 1 from public.follows f
    where f.follower_id = recipient_id and f.followee_id = sender_id and f.status = 'following')
);
create policy messages_select_participants on public.messages for select to odin_api using (
  nullif(current_setting('app.user_id', true), '')::uuid in (sender_id, recipient_id)
);
create policy messages_hide_blocked on public.messages as restrictive for select to odin_api using (
  not public.viewer_blocked_from(case when sender_id = nullif(current_setting('app.user_id', true), '')::uuid
    then recipient_id else sender_id end)
);
create policy messages_update_recipient on public.messages for update to odin_api using (
  recipient_id = nullif(current_setting('app.user_id', true), '')::uuid
) with check (recipient_id = nullif(current_setting('app.user_id', true), '')::uuid);

-- Reuse the block check that guards follows and title shares (it reads sender_id and recipient_id).
create trigger prevent_blocked_message before insert on public.messages for each row
  execute function public.prevent_blocked_social_write();

-- Per-recipient send quota that survives retries: at most 120 messages to one friend per 10 minutes.
create table public.message_recipient_windows (
  sender_id uuid not null references public.profiles(user_id) on delete cascade,
  recipient_id uuid not null references public.profiles(user_id) on delete cascade,
  started_at timestamptz not null,
  sent int not null check (sent between 1 and 120),
  primary key (sender_id, recipient_id)
);
create index message_windows_recipient_idx on public.message_recipient_windows (recipient_id);
alter table public.message_recipient_windows enable row level security;
revoke all on public.message_recipient_windows from public, anon, authenticated, service_role, odin_api;

create function public.count_message_for_recipient() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  sent_at timestamptz := statement_timestamp();
begin
  insert into public.message_recipient_windows as quota (sender_id, recipient_id, started_at, sent)
    values (new.sender_id, new.recipient_id, sent_at, 1)
  on conflict (sender_id, recipient_id) do update set
    started_at = case when quota.started_at <= sent_at - interval '10 minutes' then sent_at else quota.started_at end,
    sent = case when quota.started_at <= sent_at - interval '10 minutes' then 1 else quota.sent + 1 end
  where quota.started_at <= sent_at - interval '10 minutes' or quota.sent < 120;
  if not found then
    raise exception 'Message recipient limit reached' using constraint = 'message_recipient_rate';
  end if;
  return new;
end;
$$;
revoke all on function public.count_message_for_recipient() from public, anon, authenticated, service_role, odin_api;
create trigger count_message_for_recipient after insert on public.messages
  for each row execute function public.count_message_for_recipient();
