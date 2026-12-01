create table public.profile_safety (
  viewer_id uuid not null references public.profiles(user_id) on delete cascade,
  target_id uuid not null references public.profiles(user_id) on delete cascade,
  kind text not null check (kind in ('block', 'mute')),
  primary key (viewer_id, target_id, kind),
  check (viewer_id <> target_id)
);
create index profile_safety_target_idx on public.profile_safety (target_id, viewer_id);
alter table public.profile_safety enable row level security;
alter table public.profile_safety force row level security;
revoke all on public.profile_safety from public, anon, authenticated, service_role;
grant select, insert, delete on public.profile_safety to odin_api;
create policy profile_safety_own on public.profile_safety for all to odin_api
  using (viewer_id = nullif(current_setting('app.user_id', true), '')::uuid)
  with check (viewer_id = nullif(current_setting('app.user_id', true), '')::uuid);

create function public.profile_pair_blocked(first_id uuid, second_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profile_safety s where s.kind = 'block' and
    ((s.viewer_id = first_id and s.target_id = second_id) or (s.viewer_id = second_id and s.target_id = first_id)))
$$;
revoke all on function public.profile_pair_blocked(uuid, uuid) from public, anon, authenticated, service_role, odin_api;

create function public.viewer_blocked_from(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.profile_pair_blocked(nullif(current_setting('app.user_id', true), '')::uuid, target)
$$;
revoke all on function public.viewer_blocked_from(uuid) from public, anon, authenticated, service_role;
grant execute on function public.viewer_blocked_from(uuid) to odin_api;

create function public.viewer_safety_list() returns table (target_id uuid, kind text, display_name text, handle text)
language sql stable security definer set search_path = '' as $$
  select s.target_id, s.kind, p.display_name, p.handle
    from public.profile_safety s join public.profiles p on p.user_id = s.target_id
    where s.viewer_id = nullif(current_setting('app.user_id', true), '')::uuid
    order by p.display_name, s.target_id, s.kind
$$;
revoke all on function public.viewer_safety_list() from public, anon, authenticated, service_role;
grant execute on function public.viewer_safety_list() to odin_api;

create function public.lock_profile_pair(first_id uuid, second_id uuid) returns void
language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(least(first_id, second_id)::text || greatest(first_id, second_id)::text, 190152))
$$;
revoke all on function public.lock_profile_pair(uuid, uuid) from public, anon, authenticated, service_role, odin_api;

create function public.remove_blocked_follows() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_profile_pair(new.viewer_id, new.target_id);
  delete from public.follows
    where (follower_id = new.viewer_id and followee_id = new.target_id)
       or (follower_id = new.target_id and followee_id = new.viewer_id);
  return new;
end;
$$;
revoke all on function public.remove_blocked_follows() from public, anon, authenticated, service_role, odin_api;
create trigger remove_blocked_follows after insert on public.profile_safety for each row
  when (new.kind = 'block') execute function public.remove_blocked_follows();

create function public.prevent_blocked_social_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  first_id uuid;
  second_id uuid;
begin
  if tg_table_name = 'follows' then
    first_id := new.follower_id;
    second_id := new.followee_id;
  else
    first_id := new.sender_id;
    second_id := new.recipient_id;
  end if;
  perform public.lock_profile_pair(first_id, second_id);
  if public.profile_pair_blocked(first_id, second_id) then
    raise insufficient_privilege using message = 'Profile unavailable';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_blocked_social_write() from public, anon, authenticated, service_role, odin_api;
create trigger prevent_blocked_follow before insert on public.follows for each row
  execute function public.prevent_blocked_social_write();
create trigger prevent_blocked_share before insert on public.title_shares for each row
  execute function public.prevent_blocked_social_write();

create policy profiles_hide_blocked_profiles on public.profiles as restrictive for select to odin_api
  using (not public.viewer_blocked_from(user_id));
create policy posts_hide_blocked_authors on public.posts as restrictive for select to odin_api
  using (not public.viewer_blocked_from(user_id));
create policy posts_hide_muted_authors_in_feed on public.posts as restrictive for select to odin_api
  using (
    coalesce(current_setting('app.hide_muted_posts', true), '') <> 'true'
    or not exists (select 1 from public.profile_safety s where s.target_id = posts.user_id and s.kind = 'mute')
  );
create policy shares_hide_blocked_or_muted_senders on public.title_shares as restrictive for select to odin_api
  using (not public.viewer_blocked_from(sender_id) and not exists (
    select 1 from public.profile_safety s where s.viewer_id = title_shares.recipient_id
      and s.target_id = title_shares.sender_id and s.kind = 'mute'
  ));
