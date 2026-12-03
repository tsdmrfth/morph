-- Publish remains opt-in per request; validation-only clients keep their semantics.
alter table public.agent_requests drop constraint agent_requests_status_check;
alter table public.agent_requests add constraint agent_requests_status_check
  check (status in ('queued','running','publishing','succeeded','failed','reconcile_required'));
alter table public.agent_requests add column publish_requested boolean not null default false,
  add column result_build_id uuid references public.builds(id);
drop index public.agent_requests_one_open;
create unique index agent_requests_one_open on public.agent_requests(user_id)
  where status in ('queued','running','publishing','reconcile_required');
create table public.request_events (
  id bigint generated always as identity primary key,
  request_id uuid not null references public.agent_requests(id),
  user_id uuid not null references auth.users(id),
  code text not null check (code in ('request_queued','request_running','request_publishing','request_succeeded',
    'request_failed','request_reconcile_required','agent_sonnet','agent_opus','tool_list_dir','tool_read_file',
    'tool_write_file','static_check','repair_static','repair_compiler','runner_validation','snapshot_stored',
    'build_export','eas_publish')),
  created_at timestamptz not null default now()
);
create index request_events_cursor on public.request_events(request_id, id);
alter table public.request_events enable row level security;
create policy request_events_owner_read on public.request_events for select to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.request_events from public,anon,authenticated;
grant select on public.request_events to authenticated;
grant select,insert on public.request_events to service_role;
grant usage,select on sequence public.request_events_id_seq to service_role;
-- Progress events are fenced: a worker that passes its job id and worker id can only write while it still holds
-- the running job, so a taken-over (zombie) worker gets job_not_running and stops. The trigger passes neither.
create function public.append_request_event(p_request_id uuid,p_code text,
 p_job_id uuid default null,p_worker_id text default null) returns void
language plpgsql set search_path='' as $$
declare r public.agent_requests;
begin
 if p_job_id is not null then
  -- Same lock order as the other fenced writers: pipeline lock, then job, then request.
  perform pg_advisory_xact_lock(711003);
  perform 1 from public.jobs where id=p_job_id and status='running' and locked_by=p_worker_id for update;
  if not found then raise exception 'job_not_running'; end if;
 end if;
 select * into strict r from public.agent_requests where id=p_request_id for update;
 if (select count(*) from public.request_events where request_id=r.id) >= 1000 then return; end if;
 insert into public.request_events(request_id,user_id,code) values(r.id,r.user_id,p_code);
end $$;
create function public.request_status_event() returns trigger
language plpgsql set search_path='' as $$
begin
 if tg_op='INSERT' or new.status is distinct from old.status then
  -- A lost lease puts a running request back to queued and a worker claims it again. That is recovery, not
  -- news for the user: skip request_queued on running -> queued, and request_running when the last status
  -- event already says running.
  if tg_op='UPDATE' and new.status='queued' and old.status='running' then return new; end if;
  if tg_op='UPDATE' and new.status='running' and (select e.code from public.request_events e
   where e.request_id=new.id and e.code like 'request\_%' order by e.id desc limit 1)='request_running'
   then return new; end if;
  perform public.append_request_event(new.id,'request_'||new.status);
 end if;
 return new;
end $$;
create trigger request_status_event after insert or update on public.agent_requests
 for each row execute function public.request_status_event();
drop function public.enqueue_agent_request(uuid,uuid,text,text,text);
create or replace function public.enqueue_agent_request(p_user_id uuid, p_group_id uuid, p_runtime text,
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

create or replace function public.finish_agent_job(p_job_id uuid, p_worker_id text,
  p_snapshot_id uuid default null, p_error_code text default null) returns void
language plpgsql set search_path = '' as $$
declare j public.jobs; r public.agent_requests; s public.app_snapshots; b public.builds; new_build uuid;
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


create function public.build_request_status() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.status='succeeded' and new.publication_state='published' then
   update public.agent_requests set status='succeeded',error_code=null,updated_at=now()
    where result_build_id=new.id;
 elsif new.publication_state in ('publishing','reconcile_required') and new.status='failed' then
   update public.agent_requests set status='reconcile_required',error_code='publication_uncertain',updated_at=now()
    where result_build_id=new.id;
 elsif new.status='failed' then
   update public.agent_requests set status='failed',error_code='build_failed',updated_at=now()
    where result_build_id=new.id;
 end if;
 return new;
end $$;
create trigger build_request_status after update on public.builds
 for each row execute function public.build_request_status();
revoke all on function public.append_request_event(uuid,text,uuid,text),public.request_status_event(),
 public.build_request_status(),public.enqueue_agent_request(uuid,uuid,text,text,text,boolean)
 from public,anon,authenticated;
grant execute on function public.append_request_event(uuid,text,uuid,text),
 public.enqueue_agent_request(uuid,uuid,text,text,text,boolean) to service_role;
