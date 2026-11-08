-- Rolls back 20261108090000_agent_stages.sql. Requests that are paused or have stage state are ended first,
-- because the old schema has no place for them. Stage tables and clarifications are dropped (their data is lost).
-- Not part of the migration chain: run by hand.
begin;
update public.agent_requests set status = 'failed', error_code = 'rolled_back', updated_at = now()
  where status = 'awaiting_user';
update public.jobs set status = 'failed', updated_at = now()
  where type = 'agent' and status in ('queued','running') and payload->>'requestId' in
    (select id::text from public.agent_requests where status = 'failed' and error_code = 'rolled_back');

drop function public.cancel_agent_request(uuid, uuid);
drop function public.answer_agent_request(uuid, uuid, text);
drop function public.park_agent_request(uuid, text, text[], integer);
drop function public.save_agent_stage(uuid, text, jsonb, text, jsonb);
drop table public.request_clarifications;
drop table public.agent_request_stages;

-- Old function bodies, as defined by the earlier migrations.
drop function public.enqueue_agent_request(uuid, uuid, text, text, text, boolean, boolean);
create or replace function public.expire_stale_jobs(p_lease_seconds integer default 1800) returns integer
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
drop function public.expire_clarifications();
create or replace function public.enqueue_build(
  p_snapshot_id uuid, p_expected_group_id uuid, p_platform text default 'ios',
  p_test_render_failure boolean default false, p_source_build_id uuid default null,
  p_public_env jsonb default '{}'::jsonb
) returns uuid language plpgsql set search_path = '' as $$
declare s public.app_snapshots; b public.builds; build_id uuid;
begin
  perform pg_advisory_xact_lock(711003);
  if exists(select 1 from public.agent_requests where status in ('queued','running','publishing','reconcile_required')) then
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
create function public.enqueue_agent_request(p_user_id uuid, p_group_id uuid, p_runtime text,
  p_platform text, p_request text, p_publish boolean default false) returns uuid language plpgsql set search_path = '' as $$

declare b public.builds; request_id uuid;
begin
  perform pg_advisory_xact_lock(711003);
  -- Includes pending builds/rollback and ambiguous publication, across the single channel.
  if exists(select 1 from public.jobs where status in ('queued','running','publishing','reconcile_required'))
    or exists(select 1 from public.agent_requests where status in ('queued','running','publishing','reconcile_required'))
    or exists(select 1 from public.builds where publication_state in ('publishing','reconcile_required'))
    then raise exception 'pipeline_busy'; end if;
  select * into strict b from public.builds where user_id = p_user_id
    and eas_update_group_id = p_group_id::text and runtime_version = p_runtime
    and platform = p_platform and channel = 'production'
    and status = 'succeeded' and publication_state = 'published' and not test_render_failure;
  if not exists(select 1 from public.app_snapshots where id = b.snapshot_id and status = 'valid')
    then raise exception 'base_snapshot_invalid'; end if;
  insert into public.agent_requests(user_id, base_build_id, base_snapshot_id, expected_group_id, request_text, publish_requested)
    values(p_user_id, b.id, b.snapshot_id, p_group_id, p_request, p_publish) returning id into request_id;
  insert into public.jobs(user_id, type, status, payload)
    values(p_user_id, 'agent', 'queued', jsonb_build_object('requestId', request_id));
  return request_id;
end $$;
revoke all on function public.enqueue_agent_request(uuid,uuid,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.enqueue_agent_request(uuid,uuid,text,text,text,boolean) to service_role;

alter table public.agent_requests drop column clarify_requested;
delete from public.request_events where code in ('request_awaiting_user','stage_plan','stage_tests','stage_code','stage_checks','plan_retry');
alter table public.request_events drop constraint request_events_code_check;
alter table public.request_events add constraint request_events_code_check
  check (code in ('request_queued','request_running','request_publishing','request_succeeded',
    'request_failed','request_reconcile_required','agent_sonnet','agent_opus','tool_list_dir','tool_read_file',
    'tool_write_file','static_check','repair_static','repair_compiler','runner_validation','snapshot_stored',
    'build_export','eas_publish'));
drop index public.agent_requests_one_open;
create unique index agent_requests_one_open on public.agent_requests(user_id)
  where status in ('queued','running','publishing','reconcile_required');
alter table public.agent_requests drop constraint agent_requests_status_check;
alter table public.agent_requests add constraint agent_requests_status_check
  check (status in ('queued','running','publishing','succeeded','failed','reconcile_required'));
commit;
