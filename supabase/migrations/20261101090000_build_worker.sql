-- Phase 3: immutable inputs, transactional queue and fail-closed publication.
alter table public.builds
  add column operation text not null default 'publish' check (operation in ('publish', 'republish')),
  add column source_build_id uuid references public.builds(id),
  add column channel text not null default 'production' check (channel = 'production'),
  add column platform text not null default 'ios' check (platform in ('ios', 'android')),
  add column expected_group_id uuid,
  add column test_render_failure boolean not null default false,
  add column public_env jsonb not null default '{}'::jsonb,
  add column publication_state text not null default 'none'
    check (publication_state in ('none', 'publishing', 'published', 'reconcile_required')),
  add column publication_result jsonb,
  add column error_code text,
  add column updated_at timestamptz not null default now();

create unique index builds_eas_group_unique on public.builds(eas_update_group_id)
  where eas_update_group_id is not null;
create unique index snapshots_content_unique on public.app_snapshots
  (user_id, base_shell_commit, runtime_version, source_manifest_hash, dependency_lock_hash);
create unique index jobs_build_unique on public.jobs ((payload->>'buildId')) where type = 'build';

create function public.guard_snapshot_inputs() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'snapshot_inputs_immutable';
  end if;
  return new;
end $$;
create trigger snapshot_inputs_immutable before update on public.app_snapshots
  for each row execute function public.guard_snapshot_inputs();

create function public.guard_build_inputs() returns trigger
language plpgsql set search_path = '' as $$
declare s public.app_snapshots;
begin
  select * into strict s from public.app_snapshots where id = new.snapshot_id;
  if (new.user_id, new.shell_commit, new.runtime_version, new.dependency_lock_hash)
     is distinct from (s.user_id, s.base_shell_commit, s.runtime_version, s.dependency_lock_hash) then
    raise exception 'build_snapshot_mismatch';
  end if;
  if tg_op = 'UPDATE' and
    (to_jsonb(new) - array['status','eas_update_group_id','logs_url','publication_state',
      'publication_result','error_code','updated_at']) is distinct from
    (to_jsonb(old) - array['status','eas_update_group_id','logs_url','publication_state',
      'publication_result','error_code','updated_at']) then
    raise exception 'build_inputs_immutable';
  end if;
  return new;
end $$;
create trigger build_inputs_immutable before insert or update on public.builds
  for each row execute function public.guard_build_inputs();

create function public.enqueue_build(
  p_snapshot_id uuid, p_expected_group_id uuid, p_platform text default 'ios',
  p_test_render_failure boolean default false, p_source_build_id uuid default null,
  p_public_env jsonb default '{}'::jsonb
) returns uuid language plpgsql set search_path = '' as $$
declare s public.app_snapshots; b public.builds; build_id uuid;
begin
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

create function public.claim_build_job(p_worker_id text) returns setof public.jobs
language plpgsql set search_path = '' as $$
declare j public.jobs;
begin
  if nullif(p_worker_id, '') is null then raise exception 'worker_id_required'; end if;
  -- One production channel: serialize across users as well as per-user jobs.
  if not pg_try_advisory_xact_lock(711003) then return; end if;
  if exists(select 1 from public.jobs where type = 'build' and status = 'running')
    or exists(select 1 from public.builds where publication_state in ('publishing','reconcile_required'))
    then return; end if;
  for j in select q.* from public.jobs q
    join public.builds b on b.id::text = q.payload->>'buildId' and b.user_id = q.user_id
    where q.type = 'build' and q.status = 'queued' and q.available_at <= now()
      and b.status = 'queued'
      and not exists(select 1 from public.jobs r where r.user_id = q.user_id and r.status = 'running')
    order by q.available_at, q.created_at, q.id for update of q skip locked
  loop
    begin
      update public.jobs set status = 'running', attempt = attempt + 1,
        locked_by = p_worker_id, locked_at = now(), updated_at = now() where id = j.id
        returning * into j;
      update public.builds set status = 'running', updated_at = now()
        where id::text = j.payload->>'buildId';
      return next j;
      return;
    exception when unique_violation then
      -- Another job type claimed this user while we were acquiring the row.
      continue;
    end;
  end loop;
end $$;

create function public.begin_build_publication(p_job_id uuid, p_worker_id text) returns void
language plpgsql set search_path = '' as $$
declare j public.jobs;
begin
  select * into strict j from public.jobs where id = p_job_id and type = 'build'
    and status = 'running' and locked_by = p_worker_id for update;
  update public.builds set publication_state = 'publishing', updated_at = now()
    where id::text = j.payload->>'buildId' and status = 'running' and publication_state = 'none';
  if not found then raise exception 'publication_already_started'; end if;
end $$;

create function public.finish_build_job(p_job_id uuid, p_worker_id text,
  p_result jsonb default null, p_error_code text default null) returns void
language plpgsql set search_path = '' as $$
declare j public.jobs; b public.builds; ok boolean;
begin
  select * into strict j from public.jobs where id = p_job_id and type = 'build'
    and status = 'running' and locked_by = p_worker_id for update;
  select * into strict b from public.builds where id::text = j.payload->>'buildId' for update;
  ok := p_error_code is null and p_result is not null;
  if ok and (b.publication_state <> 'publishing'
    or p_result->>'group' is null or p_result->>'runtimeVersion' is distinct from b.runtime_version
    or p_result->>'platform' is distinct from b.platform or p_result->>'branch' is null) then
    raise exception 'invalid_publication_result';
  end if;
  if not ok and p_error_code is null then raise exception 'error_code_required'; end if;
  update public.builds set status = case when ok then 'succeeded' else 'failed' end,
    publication_state = case when ok then 'published'
      when b.publication_state = 'publishing' then 'reconcile_required' else 'none' end,
    eas_update_group_id = case when ok then p_result->>'group' else null end,
    publication_result = p_result, error_code = p_error_code, updated_at = now() where id = b.id;
  update public.jobs set status = case when ok then 'succeeded' else 'failed' end,
    updated_at = now() where id = j.id;
end $$;

-- Stale workers are deliberately NOT requeued: EAS may have published already.
-- Recovery verifies EAS metadata/message/assets, then finishes the original row.
create function public.reconcile_build_publication(p_build_id uuid, p_result jsonb)
returns void language plpgsql set search_path = '' as $$
declare b public.builds;
begin
  select * into strict b from public.builds where id = p_build_id
    and publication_state in ('publishing','reconcile_required') for update;
  if p_result->>'group' is null or p_result->>'runtimeVersion' is distinct from b.runtime_version
    or p_result->>'platform' is distinct from b.platform or p_result->>'branch' is null then
    raise exception 'invalid_reconciliation_result';
  end if;
  update public.builds set status = 'succeeded', publication_state = 'published',
    eas_update_group_id = p_result->>'group', publication_result = p_result,
    error_code = null, updated_at = now() where id = b.id;
  update public.jobs set status = 'succeeded', updated_at = now()
    where type = 'build' and payload->>'buildId' = b.id::text;
end $$;

-- Invoker functions: only the server role can call them or write these tables.
revoke all on function public.guard_snapshot_inputs(), public.guard_build_inputs(),
  public.enqueue_build(uuid, uuid, text, boolean, uuid, jsonb), public.claim_build_job(text),
  public.begin_build_publication(uuid, text), public.finish_build_job(uuid, text, jsonb, text),
  public.reconcile_build_publication(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.enqueue_build(uuid, uuid, text, boolean, uuid, jsonb),
  public.claim_build_job(text), public.begin_build_publication(uuid, text),
  public.finish_build_job(uuid, text, jsonb, text), public.reconcile_build_publication(uuid, jsonb)
  to service_role;
