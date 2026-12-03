-- User isolation through Row Level Security.
--
-- All writes (creating snapshots/builds/jobs, status updates) are performed by the
-- backend API and workers with the service-role key, which bypasses RLS entirely.
-- The authenticated role therefore only gets permission to read its own rows;
-- there is no policy for direct insert/update/delete from clients.

alter table user_apps enable row level security;
alter table app_snapshots enable row level security;
alter table builds enable row level security;
alter table jobs enable row level security;

create policy "user_apps_select_own" on user_apps
  for select to authenticated
  using (auth.uid() = user_id);

create policy "app_snapshots_select_own" on app_snapshots
  for select to authenticated
  using (auth.uid() = user_id);

create policy "builds_select_own" on builds
  for select to authenticated
  using (auth.uid() = user_id);

create policy "jobs_select_own" on jobs
  for select to authenticated
  using (auth.uid() = user_id);
