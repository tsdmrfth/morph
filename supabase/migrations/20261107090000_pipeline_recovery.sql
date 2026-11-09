-- Recovery for the single-channel pipeline: leases, idempotent completion,
-- "nothing was published" resolution and native-hash preserving reconciliation.

-- Refresh a running job's lease. Workers call this periodically while processing.
create function public.heartbeat_job(p_job_id uuid, p_worker_id text) returns void
language plpgsql set search_path = '' as $$
begin
  update public.jobs set locked_at = now(), updated_at = now()
    where id = p_job_id and status = 'running' and locked_by = p_worker_id;
  if not found then raise exception 'job_not_running'; end if;
end $$;

-- Fails running jobs whose lease expired. Never requeues: a build may already have reached EAS.
-- Agent jobs and builds that never entered publication end as failed; ambiguous builds move to
-- reconcile_required so an operator verifies EAS before the channel reopens.
create function public.expire_stale_jobs(p_lease_seconds integer default 1800) returns integer
language plpgsql set search_path = '' as $$
declare j public.jobs; n integer := 0; b public.builds;
begin
  if p_lease_seconds is null or p_lease_seconds < 0 then raise exception 'invalid_lease'; end if;
  perform pg_advisory_xact_lock(711003);
  for j in select * from public.jobs where status = 'running'
    and coalesce(locked_at, updated_at) < now() - make_interval(secs => p_lease_seconds)
    for update
  loop
    if j.type = 'agent' then
      update public.agent_requests set status = 'failed', error_code = 'lease_expired', updated_at = now()
        where id::text = j.payload->>'requestId' and status = 'running';
    else
      select * into b from public.builds where id::text = j.payload->>'buildId' for update;
      if found then
        update public.builds set status = 'failed', error_code = 'lease_expired',
          publication_state = case when b.publication_state = 'publishing' then 'reconcile_required'
            else b.publication_state end,
          updated_at = now() where id = b.id and status = 'running';
      end if;
    end if;
    update public.jobs set status = 'failed', updated_at = now() where id = j.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Claims reclaim expired leases first.
create or replace function public.claim_agent_job(p_worker_id text) returns setof public.jobs
language plpgsql set search_path = '' as $$
declare j public.jobs;
begin
  if nullif(p_worker_id, '') is null then raise exception 'worker_id_required'; end if;
  if not pg_try_advisory_xact_lock(711003) then return; end if;
  perform public.expire_stale_jobs();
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

create or replace function public.claim_build_job(p_worker_id text) returns setof public.jobs
language plpgsql set search_path = '' as $$
declare j public.jobs;
begin
  if nullif(p_worker_id, '') is null then raise exception 'worker_id_required'; end if;
  if not pg_try_advisory_xact_lock(711003) then return; end if;
  perform public.expire_stale_jobs();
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
      continue;
    end;
  end loop;
end $$;

-- A build whose publication stayed unresolved but which verifiably never reached EAS
-- (operator checked the channel head) is closed as failed, without a group.
create function public.abandon_build_publication(p_build_id uuid) returns void
language plpgsql set search_path = '' as $$
declare b public.builds;
begin
  perform pg_advisory_xact_lock(711003);
  select * into strict b from public.builds where id = p_build_id
    and publication_state in ('publishing','reconcile_required')
    and eas_update_group_id is null for update;
  update public.builds set status = 'failed', publication_state = 'none',
    error_code = 'publication_abandoned', updated_at = now() where id = b.id;
  update public.jobs set status = 'failed', updated_at = now()
    where type = 'build' and payload->>'buildId' = b.id::text and status in ('queued','running');
end $$;

-- Idempotent completion: a retried finish after a lost response succeeds when the
-- request already finished with the same snapshot.
create or replace function public.finish_agent_job(p_job_id uuid, p_worker_id text,
  p_snapshot_id uuid default null, p_error_code text default null) returns void
language plpgsql set search_path = '' as $$
declare j public.jobs; r public.agent_requests; s public.app_snapshots; b public.builds; new_build uuid;
begin
  perform pg_advisory_xact_lock(711003);
  select * into strict j from public.jobs where id = p_job_id and type = 'agent'
    and locked_by = p_worker_id for update;
  if j.status = 'succeeded' and p_snapshot_id is not null and exists(
    select 1 from public.agent_requests where id::text = j.payload->>'requestId'
      and user_id = j.user_id and result_snapshot_id = p_snapshot_id) then
    return;
  end if;
  if j.status <> 'running' then raise exception 'job_not_running'; end if;
  select * into strict r from public.agent_requests where id::text = j.payload->>'requestId'
    and user_id = j.user_id and status = 'running' for update;
  if (p_snapshot_id is null) = (p_error_code is null) then raise exception 'invalid_agent_result'; end if;
  if p_snapshot_id is not null then
    select * into strict s from public.app_snapshots where id = p_snapshot_id and status = 'valid'
      and user_id = r.user_id and parent_snapshot_id = r.base_snapshot_id
      and snapshot_manifest_hash is not null and request_summary = r.request_text
      and runtime_manifest_hash is not distinct from
        (select runtime_manifest_hash from public.app_snapshots where id = r.base_snapshot_id);
  end if;
  if p_snapshot_id is not null and r.publish_requested then
    select * into strict b from public.builds where id=r.base_build_id;
    insert into public.builds(user_id,snapshot_id,shell_commit,runtime_version,dependency_lock_hash,
      status,expected_group_id,platform,public_env)
      values(r.user_id,s.id,s.base_shell_commit,s.runtime_version,s.dependency_lock_hash,
        'queued',r.expected_group_id,b.platform,b.public_env) returning id into new_build;
    insert into public.jobs(user_id,type,status,payload)
      values(r.user_id,'build','queued',jsonb_build_object('buildId',new_build,'requestId',r.id));
    update public.agent_requests set status='publishing',result_snapshot_id=s.id,
      result_build_id=new_build,updated_at=now() where id=r.id;
    update public.jobs set status='succeeded',updated_at=now() where id=j.id;
    return;
  end if;
  update public.agent_requests set status = case when p_snapshot_id is null then 'failed' else 'succeeded' end,
    result_snapshot_id = p_snapshot_id, error_code = p_error_code, updated_at = now() where id = r.id;
  update public.jobs set status = case when p_snapshot_id is null then 'failed' else 'succeeded' end,
    updated_at = now() where id = j.id;
end $$;

-- Reconciliation keeps the plan's native manifest hash and artifact summary so later
-- normal publishes still pass the native binary check.
create or replace function public.reconcile_build_publication(p_build_id uuid, p_result jsonb)
returns void language plpgsql set search_path = '' as $$
declare b public.builds; merged jsonb;
begin
  select * into strict b from public.builds where id = p_build_id
    and publication_state in ('publishing','reconcile_required') for update;
  if p_result->>'group' is null or p_result->>'runtimeVersion' is distinct from b.runtime_version
    or p_result->>'platform' is distinct from b.platform or p_result->>'branch' is null then
    raise exception 'invalid_reconciliation_result';
  end if;
  if b.operation = 'publish' and nullif(b.publication_plan->>'nativeManifestHash', '') is null then
    raise exception 'reconciliation_plan_hash_missing';
  end if;
  merged := p_result || jsonb_build_object(
    'artifacts', b.publication_plan->'artifacts',
    'nativeManifestHash', b.publication_plan->'nativeManifestHash',
    'runnerImage', b.publication_plan->'runnerImage',
    'sourceBuildId', b.publication_plan->'sourceBuildId',
    'sourceGroup', b.publication_plan->'sourceGroup');
  update public.builds set status = 'succeeded', publication_state = 'published',
    eas_update_group_id = p_result->>'group', publication_result = merged,
    error_code = null, updated_at = now() where id = b.id;
  update public.jobs set status = 'succeeded', updated_at = now()
    where type = 'build' and payload->>'buildId' = b.id::text;
end $$;

-- Repair rows reconciled before this migration dropped the hash.
update public.builds set publication_result = publication_result ||
    jsonb_build_object('nativeManifestHash', publication_plan->'nativeManifestHash')
  where publication_state = 'published' and status = 'succeeded'
    and publication_plan->>'nativeManifestHash' is not null
    and publication_result->>'nativeManifestHash' is null;

revoke all on function public.heartbeat_job(uuid, text), public.expire_stale_jobs(integer),
  public.abandon_build_publication(uuid), public.claim_agent_job(text), public.claim_build_job(text),
  public.finish_agent_job(uuid, text, uuid, text), public.reconcile_build_publication(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.heartbeat_job(uuid, text), public.expire_stale_jobs(integer),
  public.abandon_build_publication(uuid), public.claim_agent_job(text), public.claim_build_job(text),
  public.finish_agent_job(uuid, text, uuid, text), public.reconcile_build_publication(uuid, jsonb)
  to service_role;
