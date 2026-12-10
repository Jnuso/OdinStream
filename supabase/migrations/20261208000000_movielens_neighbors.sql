create table public.movielens_neighbors (
  model_version text not null check (length(model_version) between 1 and 100),
  source_tmdb_id bigint not null check (source_tmdb_id > 0),
  candidate_tmdb_id bigint not null check (candidate_tmdb_id > 0 and candidate_tmdb_id <> source_tmdb_id),
  similarity real not null check (similarity > 0 and similarity <= 1),
  shared_raters integer not null check (shared_raters >= 5),
  primary key (model_version, source_tmdb_id, candidate_tmdb_id)
);

create index movielens_neighbors_rank_idx
  on public.movielens_neighbors (model_version, source_tmdb_id, similarity desc, candidate_tmdb_id);

alter table public.movielens_neighbors enable row level security;
revoke all on public.movielens_neighbors from public, anon, authenticated;
grant select on public.movielens_neighbors to odin_api;
create policy movielens_neighbors_read_backend on public.movielens_neighbors for select to odin_api using (true);
