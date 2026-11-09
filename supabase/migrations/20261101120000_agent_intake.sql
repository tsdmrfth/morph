-- Validation-only requests. A completed child is history, never an active pointer.
alter table public.app_snapshots add column snapshot_manifest_hash text
  check (snapshot_manifest_hash ~ '^[a-f0-9]{64}$');
-- Equal source bytes can have different parents/requests. Identity is snapshot ID.
drop index public.snapshots_content_unique;
create function public.guard_snapshot_parent() returns trigger
language plpgsql set search_path = '' as $$
declare p public.app_snapshots;
begin
  if new.parent_snapshot_id is not null then
    select * into strict p from public.app_snapshots where id = new.parent_snapshot_id and status = 'valid';
    if (new.user_id, new.base_shell_commit, new.runtime_version, new.dependency_lock_hash,
        new.runtime_manifest_hash)
      is distinct from (p.user_id, p.base_shell_commit, p.runtime_version, p.dependency_lock_hash,
        p.runtime_manifest_hash)
      or new.snapshot_manifest_hash is null then raise exception 'snapshot_parent_mismatch'; end if;
  end if;
  return new;
end $$;
create trigger snapshot_parent_guard before insert on public.app_snapshots
  for each row execute function public.guard_snapshot_parent();

create table public.agent_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  base_build_id uuid not null references public.builds(id),
  base_snapshot_id uuid not null references public.app_snapshots(id),
  expected_group_id uuid not null,
  request_text text not null check (length(btrim(request_text)) between 1 and 4000),
  status text not null default 'queued' check (status in ('queued','running','succeeded','failed')),
  result_snapshot_id uuid references public.app_snapshots(id),
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index agent_requests_one_open on public.agent_requests(user_id)
  where status in ('queued','running');
alter table public.agent_requests enable row level security;
create policy agent_requests_owner_read on public.agent_requests for select to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.agent_requests from public, anon, authenticated;
grant select on public.agent_requests to authenticated;
grant all on public.agent_requests to service_role;

create function public.enqueue_agent_request(p_user_id uuid, p_group_id uuid, p_runtime text,
  p_platform text, p_request text) returns uuid language plpgsql set search_path = '' as $$
declare b public.builds; request_id uuid;
begin
  perform pg_advisory_xact_lock(711003);
  -- Includes pending builds/rollback and ambiguous publication, across the single channel.
  if exists(select 1 from public.jobs where status in ('queued','running'))
    or exists(select 1 from public.agent_requests where status in ('queued','running'))
    or exists(select 1 from public.builds where publication_state in ('publishing','reconcile_required'))
    then raise exception 'pipeline_busy'; end if;
  select * into strict b from public.builds where user_id = p_user_id
    and eas_update_group_id = p_group_id::text and runtime_version = p_runtime
    and platform = p_platform and channel = 'production'
    and status = 'succeeded' and publication_state = 'published' and not test_render_failure;
  if not exists(select 1 from public.app_snapshots where id = b.snapshot_id and status = 'valid')
    then raise exception 'base_snapshot_invalid'; end if;
  insert into public.agent_requests(user_id, base_build_id, base_snapshot_id, expected_group_id, request_text)
    values(p_user_id, b.id, b.snapshot_id, p_group_id, p_request) returning id into request_id;
  insert into public.jobs(user_id, type, status, payload)
    values(p_user_id, 'agent', 'queued', jsonb_build_object('requestId', request_id));
  return request_id;
end $$;

create function public.claim_agent_job(p_worker_id text) returns setof public.jobs
language plpgsql set search_path = '' as $$
declare j public.jobs;
begin
  if nullif(p_worker_id, '') is null then raise exception 'worker_id_required'; end if;
  if not pg_try_advisory_xact_lock(711003) then return; end if;
  if exists(select 1 from public.jobs where status = 'running')
    or exists(select 1 from public.jobs where type = 'build' and status = 'queued')
    or exists(select 1 from public.builds where publication_state in ('publishing','reconcile_required'))
    then return; end if;
  select q.* into j from public.jobs q join public.agent_requests r on r.id::text = q.payload->>'requestId'
    and r.user_id = q.user_id and r.status = 'queued'
    where q.type = 'agent' and q.status = 'queued' and q.available_at <= now()
    order by q.created_at, q.id for update of q skip locked limit 1;
  if not found then return; end if;
  update public.jobs set status = 'running', attempt = attempt + 1, locked_by = p_worker_id,
    locked_at = now(), updated_at = now() where id = j.id returning * into j;
  update public.agent_requests set status = 'running', updated_at = now()
    where id::text = j.payload->>'requestId';
  return next j;
end $$;

create function public.finish_agent_job(p_job_id uuid, p_worker_id text,
  p_snapshot_id uuid default null, p_error_code text default null) returns void
language plpgsql set search_path = '' as $$
declare j public.jobs; r public.agent_requests; s public.app_snapshots;
begin
  perform pg_advisory_xact_lock(711003);
  select * into strict j from public.jobs where id = p_job_id and type = 'agent'
    and status = 'running' and locked_by = p_worker_id for update;
  select * into strict r from public.agent_requests where id::text = j.payload->>'requestId'
    and user_id = j.user_id and status = 'running' for update;
  if (p_snapshot_id is null) = (p_error_code is null) then raise exception 'invalid_agent_result'; end if;
  if p_snapshot_id is not null then
    select * into strict s from public.app_snapshots where id = p_snapshot_id and status = 'valid'
      and user_id = r.user_id and parent_snapshot_id = r.base_snapshot_id
      and snapshot_manifest_hash is not null and request_summary = r.request_text;
  end if;
  update public.agent_requests set status = case when p_snapshot_id is null then 'failed' else 'succeeded' end,
    result_snapshot_id = p_snapshot_id, error_code = p_error_code, updated_at = now() where id = r.id;
  update public.jobs set status = case when p_snapshot_id is null then 'failed' else 'succeeded' end,
    updated_at = now() where id = j.id;
end $$;

-- All existing operator enqueue paths share the request chain lock.
create or replace function public.enqueue_build(
  p_snapshot_id uuid, p_expected_group_id uuid, p_platform text default 'ios',
  p_test_render_failure boolean default false, p_source_build_id uuid default null,
  p_public_env jsonb default '{}'::jsonb
) returns uuid language plpgsql set search_path = '' as $$
declare s public.app_snapshots; b public.builds; build_id uuid;
begin
  perform pg_advisory_xact_lock(711003);
  if exists(select 1 from public.agent_requests where status in ('queued','running')) then
    raise exception 'pipeline_busy'; end if;
  select * into strict s from public.app_snapshots where id = p_snapshot_id and status = 'valid';
  if p_source_build_id is not null then
    select * into strict b from public.builds where id = p_source_build_id
      and status = 'succeeded' and publication_state = 'published';
    if b.snapshot_id <> s.id or b.platform <> p_platform or p_test_render_failure then
      raise exception 'republish_source_mismatch';
    end if;
  end if;
  if p_expected_group_id is null then raise exception 'expected_group_required'; end if;
  insert into public.builds(user_id, snapshot_id, shell_commit, runtime_version,
    dependency_lock_hash, status, operation, source_build_id, expected_group_id,
    platform, test_render_failure, public_env)
  values(s.user_id, s.id, s.base_shell_commit, s.runtime_version, s.dependency_lock_hash,
    'queued', case when p_source_build_id is null then 'publish' else 'republish' end,
    p_source_build_id, p_expected_group_id, p_platform,
    case when p_source_build_id is null then p_test_render_failure else b.test_render_failure end,
    case when p_source_build_id is null then p_public_env else b.public_env end)
  returning id into build_id;
  insert into public.jobs(user_id, type, status, payload)
    values(s.user_id, 'build', 'queued', jsonb_build_object('buildId', build_id));
  return build_id;
end $$;

revoke all on function public.guard_snapshot_parent(),
  public.enqueue_build(uuid, uuid, text, boolean, uuid, jsonb),
  public.enqueue_agent_request(uuid, uuid, text, text, text), public.claim_agent_job(text),
  public.finish_agent_job(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.enqueue_build(uuid, uuid, text, boolean, uuid, jsonb),
  public.enqueue_agent_request(uuid, uuid, text, text, text), public.claim_agent_job(text),
  public.finish_agent_job(uuid, text, uuid, text) to service_role;
