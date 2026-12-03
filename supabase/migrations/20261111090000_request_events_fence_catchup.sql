-- Catch-up for databases that applied request_publish_events before it was edited in place: progress events
-- are fenced by job and worker, and a lost lease does not repeat request_queued/request_running events.
-- A database built from scratch already has all of this, so every statement is safe to repeat.
drop function if exists public.append_request_event(uuid, text);

create or replace function public.append_request_event(p_request_id uuid,p_code text,
 p_job_id uuid default null,p_worker_id text default null) returns void
language plpgsql set search_path='' as $$
declare r public.agent_requests;
begin
 if p_job_id is not null then
  perform pg_advisory_xact_lock(711003);
  perform 1 from public.jobs where id=p_job_id and status='running' and locked_by=p_worker_id for update;
  if not found then raise exception 'job_not_running'; end if;
 end if;
 select * into strict r from public.agent_requests where id=p_request_id for update;
 if (select count(*) from public.request_events where request_id=r.id) >= 1000 then return; end if;
 insert into public.request_events(request_id,user_id,code) values(r.id,r.user_id,p_code);
end $$;

create or replace function public.request_status_event() returns trigger
language plpgsql set search_path='' as $$
begin
 if tg_op='INSERT' or new.status is distinct from old.status then
  if tg_op='UPDATE' and new.status='queued' and old.status='running' then return new; end if;
  if tg_op='UPDATE' and new.status='running' and (select e.code from public.request_events e
   where e.request_id=new.id and e.code like 'request\_%' order by e.id desc limit 1)='request_running'
   then return new; end if;
  perform public.append_request_event(new.id,'request_'||new.status);
 end if;
 return new;
end $$;

revoke all on function public.append_request_event(uuid,text,uuid,text),public.request_status_event()
 from public,anon,authenticated;
grant execute on function public.append_request_event(uuid,text,uuid,text) to service_role;
