-- Agent stages: a paused "awaiting_user" state with one clarification round, durable per-request stage
-- state, and reclaim of a lost agent lease for requests that have stage state.
--
-- Flag-off behaviour is unchanged: nothing here is reached unless a worker writes stage state or parks a
-- request, and a request without a stage row still fails on lease expiry exactly as before.
-- Apply this BEFORE deploying a worker that reports the new event codes: report() fails on unknown codes.

-- 1. Status and event codes. The status trigger turns every status into a 'request_<status>' event, so the
-- new code must be allowed in the same migration as the new status.
alter table public.agent_requests drop constraint agent_requests_status_check;
alter table public.agent_requests add constraint agent_requests_status_check
  check (status in ('queued','running','awaiting_user','publishing','succeeded','failed','reconcile_required'));

-- Open requests (including a paused one) keep the single channel: the request pins its base build and
-- channel head, so another publish while it waits would make the resume fail.
drop index public.agent_requests_one_open;
create unique index agent_requests_one_open on public.agent_requests(user_id)
  where status in ('queued','running','awaiting_user','publishing','reconcile_required');

alter table public.request_events drop constraint request_events_code_check;
alter table public.request_events add constraint request_events_code_check
  check (code in ('request_queued','request_running','request_awaiting_user','request_publishing','request_succeeded',
    'request_failed','request_reconcile_required','agent_sonnet','agent_opus','tool_list_dir','tool_read_file',
    'tool_write_file','static_check','repair_static','repair_compiler','runner_validation','snapshot_stored',
    'build_export','eas_publish','stage_plan','stage_tests','stage_code','stage_checks','plan_retry'));

-- The client must opt in to a paused state: an app that does not know it would poll a paused request forever.
alter table public.agent_requests add column clarify_requested boolean not null default false;

-- 2. Per-request stage state. Worker-only: RLS on, no policy, no client grant. Plans and tests are derived
-- from the request and the user's source, so they never become readable through the API.
create table public.agent_request_stages (
  request_id uuid primary key references public.agent_requests(id),
  user_id uuid not null references auth.users(id),
  -- Flags pinned when the request first started; a reclaim uses these, never the worker's current settings.
  run_stages jsonb not null,
  config_hash text,
  stage_state jsonb check (stage_state is null or pg_column_size(stage_state) <= 196608),
  resume_count integer not null default 0 check (resume_count between 0 and 2),
  updated_at timestamptz not null default now()
);
alter table public.agent_request_stages enable row level security;
revoke all on public.agent_request_stages from public, anon, authenticated;
-- Insert and update too: every RPC here runs as the caller, and even the row lock in expire_stale_jobs
-- (select ... for update) needs update rights. Without them flag-off lease expiry would fail.
grant select, insert, update on public.agent_request_stages to service_role;

-- 3. The one clarification a request may ask: fixed reason words, a deadline and the user's own answer.
create table public.request_clarifications (
  request_id uuid primary key references public.agent_requests(id),
  user_id uuid not null references auth.users(id),
  reasons text[] not null check (cardinality(reasons) between 1 and 3
    and reasons <@ array['ambiguous_target','missing_detail','out_of_scope']),
  awaiting_until timestamptz not null,
  answer text check (answer is null or length(btrim(answer)) between 1 and 1000),
  answered_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.request_clarifications enable row level security;
create policy request_clarifications_owner_read on public.request_clarifications for select to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.request_clarifications from public, anon, authenticated;
grant select on public.request_clarifications to authenticated;
grant select, insert, update on public.request_clarifications to service_role;

-- 4. Expiry. Callers hold the pipeline advisory lock (711003). Called from every path that decides whether
-- the channel is free, so an unanswered question cannot block it while no worker happens to poll.
create function public.expire_clarifications() returns integer
language plpgsql set search_path = '' as $$
declare n integer;
begin
  with expired as (
    update public.agent_requests r set status = 'failed', error_code = 'clarification_expired', updated_at = now()
      from public.request_clarifications c
      where c.request_id = r.id and r.status = 'awaiting_user' and c.awaiting_until < now()
      returning r.id)
  select count(*) into n from expired;
  return n;
end $$;

-- Same expiry for callers that do not hold the lock themselves (the API, when a question is read after its deadline).
create function public.expire_clarifications_locked() returns integer
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(711003);
  return public.expire_clarifications();
end $$;

-- A lost lease no longer ends a request that has stage state: it is requeued (at most twice) and resumes.
-- Without a stage row (every flag-off request) the branch is the original one. Agent jobs never reach EAS
-- before publication, so requeueing them cannot double-publish. Writers are fenced by job id and worker id.
create or replace function public.expire_stale_jobs(p_lease_seconds integer default 1800) returns integer
language plpgsql set search_path = '' as $$
declare j public.jobs; n integer := 0; b public.builds; st public.agent_request_stages;
begin
  if p_lease_seconds is null or p_lease_seconds < 0 then raise exception 'invalid_lease'; end if;
  perform pg_advisory_xact_lock(711003);
  perform public.expire_clarifications();
  for j in select * from public.jobs where status = 'running'
    and coalesce(locked_at, updated_at) < now() - make_interval(secs => p_lease_seconds)
    for update
  loop
    if j.type = 'agent' then
      select * into st from public.agent_request_stages where request_id::text = j.payload->>'requestId' for update;
      if found and st.resume_count < 2 then
        update public.agent_requests set status = 'queued', updated_at = now()
          where id = st.request_id and status = 'running';
        -- Only requeue the job if its request really went back to queued; otherwise the job would sit
        -- queued forever (claim needs a queued request) and block the single channel.
        if found then
          update public.agent_request_stages set resume_count = resume_count + 1, updated_at = now()
            where request_id = st.request_id;
          update public.jobs set status = 'queued', locked_by = null, locked_at = null,
            available_at = now(), updated_at = now() where id = j.id;
          n := n + 1;
          continue;
        end if;
      end if;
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

-- 5. Stage state writes, fenced: only the worker that holds the running job may write.
create function public.save_agent_stage(p_job_id uuid, p_worker_id text, p_run_stages jsonb,
  p_config_hash text, p_state jsonb) returns void
language plpgsql set search_path = '' as $$
declare j public.jobs; r public.agent_requests;
begin
  perform pg_advisory_xact_lock(711003);
  select * into strict j from public.jobs where id = p_job_id and type = 'agent'
    and status = 'running' and locked_by = p_worker_id for update;
  select * into strict r from public.agent_requests where id::text = j.payload->>'requestId'
    and user_id = j.user_id and status = 'running' for update;
  -- run_stages is pinned by the first write; later writes keep it.
  insert into public.agent_request_stages(request_id, user_id, run_stages, config_hash, stage_state)
    values(r.id, r.user_id, p_run_stages, p_config_hash, p_state)
    on conflict (request_id) do update set config_hash = excluded.config_hash,
      stage_state = coalesce(excluded.stage_state, public.agent_request_stages.stage_state),
      updated_at = now();
end $$;

-- 6. Pausing: the job ends and the request waits for the user. Idempotent on a lost response.
create function public.park_agent_request(p_job_id uuid, p_worker_id text, p_reasons text[],
  p_ttl_seconds integer default 7200) returns void
language plpgsql set search_path = '' as $$
declare j public.jobs; r public.agent_requests;
begin
  perform pg_advisory_xact_lock(711003);
  select * into strict j from public.jobs where id = p_job_id and type = 'agent' and locked_by = p_worker_id for update;
  select * into strict r from public.agent_requests where id::text = j.payload->>'requestId'
    and user_id = j.user_id for update;
  if j.status = 'succeeded' and r.status = 'awaiting_user' then return; end if;
  if j.status <> 'running' or r.status <> 'running' then raise exception 'job_not_running'; end if;
  if not r.clarify_requested then raise exception 'clarification_not_requested'; end if;
  if exists(select 1 from public.request_clarifications where request_id = r.id) then
    raise exception 'clarification_already_asked'; end if;
  if p_ttl_seconds is null or p_ttl_seconds not between 60 and 86400 then raise exception 'invalid_ttl'; end if;
  insert into public.request_clarifications(request_id, user_id, reasons, awaiting_until)
    values(r.id, r.user_id, p_reasons, now() + make_interval(secs => p_ttl_seconds));
  update public.agent_requests set status = 'awaiting_user', updated_at = now() where id = r.id;
  update public.jobs set status = 'succeeded', updated_at = now() where id = j.id;
end $$;

-- The user's answer starts a new job; the request text itself never changes (the child snapshot's
-- request_summary is compared with it on completion).
create function public.answer_agent_request(p_request_id uuid, p_user_id uuid, p_answer text) returns void
language plpgsql set search_path = '' as $$
declare r public.agent_requests;
begin
  perform pg_advisory_xact_lock(711003);
  perform public.expire_clarifications();
  select * into r from public.agent_requests where id = p_request_id and user_id = p_user_id
    and status = 'awaiting_user' for update;
  if not found then raise exception 'clarification_unavailable'; end if;
  if p_answer is null or length(btrim(p_answer)) not between 1 and 1000 then raise exception 'invalid_answer'; end if;
  update public.request_clarifications set answer = p_answer, answered_at = now()
    where request_id = r.id and answer is null and awaiting_until >= now();
  if not found then raise exception 'clarification_unavailable'; end if;
  update public.agent_requests set status = 'queued', updated_at = now() where id = r.id;
  -- attempt 1: the claim adds one, so the worker sees attempt > 1 and loads the pinned flags and the answer.
  insert into public.jobs(user_id, type, status, payload, attempt)
    values(r.user_id, 'agent', 'queued', jsonb_build_object('requestId', r.id), 1);
end $$;

-- Ends a paused request. Users cancel their own; an operator (service role) may pass a null user.
create function public.cancel_agent_request(p_request_id uuid, p_user_id uuid default null) returns void
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(711003);
  update public.agent_requests set status = 'failed', error_code = 'request_cancelled', updated_at = now()
    where id = p_request_id and status = 'awaiting_user' and (p_user_id is null or user_id = p_user_id);
  if not found then raise exception 'clarification_unavailable'; end if;
end $$;

-- 7. Intake: the open-request checks include the paused state, and the client opts in per request.
drop function public.enqueue_agent_request(uuid,uuid,text,text,text,boolean);
create function public.enqueue_agent_request(p_user_id uuid, p_group_id uuid, p_runtime text,
  p_platform text, p_request text, p_publish boolean default false, p_clarify boolean default false)
returns uuid language plpgsql set search_path = '' as $$
declare b public.builds; request_id uuid;
begin
  perform pg_advisory_xact_lock(711003);
  perform public.expire_clarifications();
  -- Includes pending builds/rollback and ambiguous publication, across the single channel.
  if exists(select 1 from public.jobs where status in ('queued','running','publishing','reconcile_required'))
    or exists(select 1 from public.agent_requests
      where status in ('queued','running','awaiting_user','publishing','reconcile_required'))
    or exists(select 1 from public.builds where publication_state in ('publishing','reconcile_required'))
    then raise exception 'pipeline_busy'; end if;
  select * into strict b from public.builds where user_id = p_user_id
    and eas_update_group_id = p_group_id::text and runtime_version = p_runtime
    and platform = p_platform and channel = 'production'
    and status = 'succeeded' and publication_state = 'published' and not test_render_failure;
  if not exists(select 1 from public.app_snapshots where id = b.snapshot_id and status = 'valid')
    then raise exception 'base_snapshot_invalid'; end if;
  insert into public.agent_requests(user_id, base_build_id, base_snapshot_id, expected_group_id, request_text,
    publish_requested, clarify_requested)
    values(p_user_id, b.id, b.snapshot_id, p_group_id, p_request, p_publish, p_clarify) returning id into request_id;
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
  perform public.expire_clarifications();
  if exists(select 1 from public.agent_requests
    where status in ('queued','running','awaiting_user','publishing','reconcile_required')) then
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

revoke all on function public.expire_clarifications(), public.expire_clarifications_locked(), public.expire_stale_jobs(integer),
  public.save_agent_stage(uuid, text, jsonb, text, jsonb), public.park_agent_request(uuid, text, text[], integer),
  public.answer_agent_request(uuid, uuid, text), public.cancel_agent_request(uuid, uuid),
  public.enqueue_agent_request(uuid, uuid, text, text, text, boolean, boolean),
  public.enqueue_build(uuid, uuid, text, boolean, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.expire_clarifications(), public.expire_clarifications_locked(), public.expire_stale_jobs(integer),
  public.save_agent_stage(uuid, text, jsonb, text, jsonb), public.park_agent_request(uuid, text, text[], integer),
  public.answer_agent_request(uuid, uuid, text), public.cancel_agent_request(uuid, uuid),
  public.enqueue_agent_request(uuid, uuid, text, text, text, boolean, boolean),
  public.enqueue_build(uuid, uuid, text, boolean, uuid, jsonb) to service_role;
