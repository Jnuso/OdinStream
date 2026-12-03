grant delete on public.post_upvotes to odin_api;

create policy post_upvotes_delete_own on public.post_upvotes for delete to odin_api
  using (voter_id = nullif(current_setting('app.user_id', true), '')::uuid);
