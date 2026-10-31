-- Explicit privileges also work on projects without legacy default API grants.
revoke all on public.user_apps, public.app_snapshots, public.builds, public.jobs
  from anon, authenticated;
grant select on public.user_apps, public.app_snapshots, public.builds, public.jobs
  to authenticated;
grant all on public.user_apps, public.app_snapshots, public.builds, public.jobs
  to service_role;

-- Sources are server/worker-only. No client storage.objects policies are added.
-- Object keys: snapshots/{userId}/{snapshotId}/{path}
insert into storage.buckets (id, name, public)
values ('snapshot_blobs', 'snapshot_blobs', false);
