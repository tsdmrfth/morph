-- Persist checked export hashes/target BEFORE invoking the external publisher.
-- Survives a worker crash or an EAS-success/DB-write failure.
alter table public.builds add column publication_plan jsonb;

create or replace function public.guard_build_inputs() returns trigger
language plpgsql set search_path = '' as $$
declare s public.app_snapshots;
begin
  select * into strict s from public.app_snapshots where id = new.snapshot_id;
  if (new.user_id, new.shell_commit, new.runtime_version, new.dependency_lock_hash)
     is distinct from (s.user_id, s.base_shell_commit, s.runtime_version, s.dependency_lock_hash) then
    raise exception 'build_snapshot_mismatch';
  end if;
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - array['status','eas_update_group_id','logs_url','publication_state',
      'publication_plan','publication_result','error_code','updated_at']) is distinct from
    (to_jsonb(old) - array['status','eas_update_group_id','logs_url','publication_state',
      'publication_plan','publication_result','error_code','updated_at']) then
      raise exception 'build_inputs_immutable';
    end if;
    if old.publication_plan is not null and new.publication_plan is distinct from old.publication_plan then
      raise exception 'publication_plan_immutable';
    end if;
  end if;
  return new;
end $$;

drop function public.begin_build_publication(uuid, text);
create function public.begin_build_publication(p_job_id uuid, p_worker_id text, p_plan jsonb)
returns void language plpgsql set search_path = '' as $$
declare j public.jobs;
begin
  if nullif(p_plan->>'branch', '') is null then raise exception 'publication_plan_required'; end if;
  select * into strict j from public.jobs where id = p_job_id and type = 'build'
    and status = 'running' and locked_by = p_worker_id for update;
  update public.builds set publication_state = 'publishing', publication_plan = p_plan, updated_at = now()
    where id::text = j.payload->>'buildId' and status = 'running' and publication_state = 'none';
  if not found then raise exception 'publication_already_started'; end if;
end $$;
revoke all on function public.begin_build_publication(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.begin_build_publication(uuid, text, jsonb) to service_role;
