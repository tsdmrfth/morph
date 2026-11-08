-- A paused request no longer holds the single pipeline channel. Waiting for a person's answer must not
-- block everyone else (or the same user's next request), so "awaiting_user" leaves the open-request checks and
-- the one-open-request index. Taking the request back is guarded instead: the answer needs a free channel
-- (pipeline_busy otherwise, the question stays open) and an unchanged published head (otherwise the request ends
-- with clarification_base_changed). Rollback: supabase/rollbacks/20261109090000_awaiting_user_frees_channel.down.sql
drop index public.agent_requests_one_open;
create unique index agent_requests_one_open on public.agent_requests(user_id)
  where status in ('queued','running','publishing','reconcile_required');

create or replace function public.enqueue_agent_request(p_user_id uuid, p_group_id uuid, p_runtime text,
  p_platform text, p_request text, p_publish boolean default false, p_clarify boolean default false)
returns uuid language plpgsql set search_path = '' as $$
declare b public.builds; request_id uuid;
begin
  perform pg_advisory_xact_lock(711003);
  perform public.expire_clarifications();
  -- Includes pending builds/rollback and ambiguous publication, across the single channel.
  if exists(select 1 from public.jobs where status in ('queued','running','publishing','reconcile_required'))
    or exists(select 1 from public.agent_requests
      where status in ('queued','running','publishing','reconcile_required'))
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
    where status in ('queued','running','publishing','reconcile_required')) then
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

create or replace function public.answer_agent_request(p_request_id uuid, p_user_id uuid, p_answer text) returns void
language plpgsql set search_path = '' as $$
declare r public.agent_requests; base public.builds;
begin
  perform pg_advisory_xact_lock(711003);
  perform public.expire_clarifications();
  select * into r from public.agent_requests where id = p_request_id and user_id = p_user_id
    and status = 'awaiting_user' for update;
  if not found then raise exception 'clarification_unavailable'; end if;
  if p_answer is null or length(btrim(p_answer)) not between 1 and 1000 then raise exception 'invalid_answer'; end if;
  if not exists(select 1 from public.request_clarifications
    where request_id = r.id and answer is null and awaiting_until >= now()) then
    raise exception 'clarification_unavailable'; end if;
  -- A paused request does not hold the channel, so taking it back needs the channel to be free again.
  -- The user keeps the question open and can answer again once the other work is done.
  if exists(select 1 from public.jobs where status in ('queued','running','publishing','reconcile_required'))
    or exists(select 1 from public.agent_requests
      where status in ('queued','running','publishing','reconcile_required'))
    or exists(select 1 from public.builds where publication_state in ('publishing','reconcile_required'))
    then raise exception 'pipeline_busy'; end if;
  -- The request was planned against one published head. If another change was published while the
  -- question was open, that plan is stale: end the request with a fixed code instead of building on it.
  select * into strict base from public.builds where id = r.base_build_id;
  if exists(select 1 from public.builds nb where nb.user_id = r.user_id and nb.id <> base.id
    and nb.platform = base.platform and nb.runtime_version = base.runtime_version and nb.channel = base.channel
    and nb.status = 'succeeded' and nb.publication_state = 'published' and nb.created_at > base.created_at) then
    update public.agent_requests set status = 'failed', error_code = 'clarification_base_changed', updated_at = now()
      where id = r.id;
    return;
  end if;
  update public.request_clarifications set answer = p_answer, answered_at = now() where request_id = r.id;
  update public.agent_requests set status = 'queued', updated_at = now() where id = r.id;
  -- attempt 1: the claim adds one, so the worker sees attempt > 1 and loads the pinned flags and the answer.
  insert into public.jobs(user_id, type, status, payload, attempt)
    values(r.user_id, 'agent', 'queued', jsonb_build_object('requestId', r.id), 1);
end $$;

revoke all on function public.answer_agent_request(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.answer_agent_request(uuid, uuid, text) to service_role;
