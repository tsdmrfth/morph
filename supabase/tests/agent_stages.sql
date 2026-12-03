-- Scenario test for 20261108090000_agent_stages.sql. Run against a database with every migration applied
-- (and Supabase's roles/auth stubs), e.g.:  psql -v ON_ERROR_STOP=1 -f supabase/tests/agent_stages.sql
-- The RPC scenarios run as service_role, the role the workers use, so missing table grants show up here.
-- Everything is rolled back at the end.
\set ON_ERROR_STOP on
begin;
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002');
insert into public.app_snapshots(id,user_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,status)
  values ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001',repeat('1',40),'r','h','l','valid');
insert into public.builds(id,user_id,snapshot_id,shell_commit,runtime_version,dependency_lock_hash,status,publication_state,eas_update_group_id,platform,channel)
  values ('20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',repeat('1',40),'r','l','succeeded','published','30000000-0000-4000-8000-000000000001','ios','production');

create function pg_temp.fails(sql text, expect text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then
    if sqlerrm like '%'||expect||'%' then return; end if;
    raise exception 'wrong error for [%]: %', sql, sqlerrm;
  end;
  raise exception 'expected failure [%] for [%]', expect, sql;
end $$;

set local role service_role;

do $$
declare rid uuid; j public.jobs; r public.agent_requests; u1 uuid := '00000000-0000-4000-8000-000000000001'; u2 uuid := '00000000-0000-4000-8000-000000000002';
 rid2 uuid; rid3 uuid;
begin
  -- A/B: enqueue with clarify, claim, fenced stage write
  rid := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','make it blue',false,true);
  select * into j from public.claim_agent_job('w1');
  assert j.status='running' and j.locked_by='w1', 'claim';
  perform pg_temp.fails(format('select public.save_agent_stage(%L,%L,%L,%L,%L)', j.id,'w2','{"plan":true}','h','{"a":1}'),'');
  perform public.save_agent_stage(j.id,'w1','{"plan":true}','h1','{"a":1}');
  perform public.save_agent_stage(j.id,'w1','{"plan":true}','h2',null); -- null state keeps the old state
  assert (select stage_state->>'a' from public.agent_request_stages where request_id=rid)='1','state kept';
  assert (select config_hash from public.agent_request_stages where request_id=rid)='h2','hash updated';
  perform pg_temp.fails(format('select public.save_agent_stage(%L,%L,%L,%L,%L)', j.id,'w1','{}','h',(select jsonb_build_object('x',repeat('a',250000)))),'');

  -- C: park
  perform public.park_agent_request(j.id,'w1',array['missing_detail'],7200);
  perform public.park_agent_request(j.id,'w1',array['missing_detail'],7200); -- idempotent
  select * into r from public.agent_requests where id=rid;
  assert r.status='awaiting_user', 'awaiting';
  assert (select status from public.jobs where id=j.id)='succeeded', 'job ended';
  assert exists(select 1 from public.request_events where request_id=rid and code='request_awaiting_user'), 'event';
  -- a paused request does not hold the channel: new intake and builds are not refused for it
  begin
    perform public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','x');
    raise exception 'probe_done';
  exception when others then
    if sqlerrm <> 'probe_done' then raise; end if;
  end;
  begin
    perform public.enqueue_build('10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001');
    raise exception 'probe_done';
  exception when others then
    if sqlerrm <> 'probe_done' then raise; end if;
  end;
  assert not exists(select 1 from public.claim_agent_job('w1')), 'nothing to claim while paused';

  -- D: answer
  perform pg_temp.fails(format('select public.answer_agent_request(%L,%L,%L)',rid,u2,'blue'),'clarification_unavailable');
  perform pg_temp.fails(format('select public.answer_agent_request(%L,%L,%L)',rid,u1,'   '),'invalid_answer');
  perform public.answer_agent_request(rid,u1,'the header button');
  perform pg_temp.fails(format('select public.answer_agent_request(%L,%L,%L)',rid,u1,'again'),'clarification_unavailable');
  assert (select status from public.agent_requests where id=rid)='queued','requeued';
  select * into j from public.claim_agent_job('w1');
  assert j.id is not null and (j.payload->>'requestId')::uuid=rid, 'second job';
  assert j.attempt = 2, 'an answered job reads as a later claim, so the worker loads the pinned flags and the answer';
  perform pg_temp.fails(format('select public.park_agent_request(%L,%L,%L)',j.id,'w1','{ambiguous_target}'),'clarification_already_asked');
  assert (select request_text from public.agent_requests where id=rid)='make it blue','text unchanged';
  perform public.finish_agent_job(j.id,'w1',null,'agent_plan_uncertain');
  assert (select error_code from public.agent_requests where id=rid)='agent_plan_uncertain','failed with code';

  -- G: not opted in
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','plain');
  select * into j from public.claim_agent_job('w1');
  perform pg_temp.fails(format('select public.park_agent_request(%L,%L,%L)',j.id,'w1','{out_of_scope}'),'clarification_not_requested');
  perform pg_temp.fails(format('select public.park_agent_request(%L,%L,%L)',j.id,'w1','{bogus}'),'clarification_not_requested');
  -- F2: no stage row: lease expiry fails exactly as before
  update public.jobs set locked_at=now()-interval '2 hours' where id=j.id;
  perform public.expire_stale_jobs();
  assert (select status||'/'||error_code from public.agent_requests where id=rid2)='failed/lease_expired','flag-off lease expiry unchanged';
  assert (select status from public.jobs where id=j.id)='failed','job failed';

  -- F: stage row present: requeue twice, then fail
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','staged');
  for i in 1..3 loop
    select * into j from public.claim_agent_job('w'||i);
    assert j.id is not null and j.locked_by='w'||i, 'reclaimed by '||i;
    if i=1 then perform public.save_agent_stage(j.id,'w1','{"plan":true}','h',null); end if;
    update public.jobs set locked_at=now()-interval '2 hours' where id=j.id;
    perform public.expire_stale_jobs();
    if i<3 then assert (select status from public.agent_requests where id=rid2)='queued','requeued '||i;
      assert (select status from public.jobs where id=j.id)='queued','job queued '||i;
      -- zombie of the previous claim is fenced
      perform pg_temp.fails(format('select public.save_agent_stage(%L,%L,%L,%L,%L)',j.id,'w'||i,'{}','h','{}'),'');
    end if;
  end loop;
  assert (select status||'/'||error_code from public.agent_requests where id=rid2)='failed/lease_expired','gave up after 2 resumes';
  assert (select resume_count from public.agent_request_stages where request_id=rid2)=2,'count';

  -- requeue must not strand the job when the request is no longer running
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','moved away');
  select * into j from public.claim_agent_job('w1');
  perform public.save_agent_stage(j.id,'w1','{"plan":true}','h',null);
  update public.agent_requests set status='failed', error_code='operator' where id=rid2;
  update public.jobs set locked_at=now()-interval '2 hours' where id=j.id;
  perform public.expire_stale_jobs();
  assert (select status from public.jobs where id=j.id)='failed','job not left queued behind a failed request';
  assert (select resume_count from public.agent_request_stages where request_id=rid2)=0,'no resume counted';
  assert not exists(select 1 from public.jobs where status='queued'),'channel is not wedged';

  -- E: expiry
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','expiring',false,true);
  select * into j from public.claim_agent_job('w1');
  perform public.park_agent_request(j.id,'w1','{ambiguous_target,out_of_scope}',60);
  update public.request_clarifications set awaiting_until=now()-interval '1 second' where request_id=rid2;
  perform pg_temp.fails(format('select public.answer_agent_request(%L,%L,%L)',rid2,u1,'late'),'clarification_unavailable');
  assert (select status from public.agent_requests where id=rid2)='awaiting_user','a raising answer rolls back its own expiry';
  assert not exists(select 1 from public.claim_agent_job('w1')), 'claim path expires without raising';
  assert (select status||'/'||error_code from public.agent_requests where id=rid2)='failed/clarification_expired','expired by the claim path';

  -- cancel
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','cancel me',false,true);
  select * into j from public.claim_agent_job('w1');
  perform public.park_agent_request(j.id,'w1','{missing_detail}',600);
  perform pg_temp.fails(format('select public.cancel_agent_request(%L,%L)',rid2,u2),'clarification_unavailable');
  perform public.cancel_agent_request(rid2,u1);
  assert (select error_code from public.agent_requests where id=rid2)='request_cancelled','cancelled';
  -- I: a paused request does not hold the channel, but taking it back needs a free channel
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','waiting',false,true);
  select * into j from public.claim_agent_job('w1');
  perform public.park_agent_request(j.id,'w1','{missing_detail}',600);
  rid3 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','meanwhile');
  perform pg_temp.fails(format('select public.answer_agent_request(%L,%L,%L)',rid2,u1,'now'),'pipeline_busy');
  assert (select status from public.agent_requests where id=rid2)='awaiting_user','question stays open when busy';
  select * into j from public.claim_agent_job('w1');
  perform public.finish_agent_job(j.id,'w1',null,'agent_pipeline_failed');
  perform public.answer_agent_request(rid2,u1,'now');
  assert (select status from public.agent_requests where id=rid2)='queued','answered once the channel is free';
  select * into j from public.claim_agent_job('w1');
  perform public.finish_agent_job(j.id,'w1',null,'agent_pipeline_failed');

  -- K: progress events are fenced by job and worker; a lost lease requeue does not repeat queued/running
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','fenced',false,true);
  select * into j from public.claim_agent_job('w1');
  perform public.append_request_event(rid2,'agent_sonnet',j.id,'w1');
  perform pg_temp.fails(format('select public.append_request_event(%L,%L,%L,%L)',rid2,'agent_opus',j.id,'w2'),'job_not_running');
  perform pg_temp.fails(format('select public.append_request_event(%L,%L,%L,%L)',rid2,'agent_opus',gen_random_uuid(),'w1'),'job_not_running');
  assert (select count(*) from public.request_events where request_id=rid2 and code='agent_sonnet')=1,'owner event written';
  assert not exists(select 1 from public.request_events where request_id=rid2 and code='agent_opus'),'zombie event refused';
  perform public.append_request_event(rid2,'agent_opus'); -- unfenced form still works for the trigger and old callers
  assert (select count(*) from public.request_events where request_id=rid2 and code='agent_opus')=1,'unfenced form writes';
  perform public.save_agent_stage(j.id,'w1','{"plan":true}','h','{}');
  update public.jobs set locked_at = now() - interval '1 hour' where id=j.id;
  perform public.expire_stale_jobs(1800);
  assert (select status from public.agent_requests where id=rid2)='queued','requeued after lease loss';
  select * into j from public.claim_agent_job('w2');
  assert (select count(*) from public.request_events where request_id=rid2 and code='request_queued')=1,'queued not repeated';
  assert (select count(*) from public.request_events where request_id=rid2 and code='request_running')=1,'running not repeated';
  perform public.finish_agent_job(j.id,'w2',null,'agent_pipeline_failed');

  -- L: the question after a park/answer still shows queued and running again (a real resume, not a requeue)
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','resume',false,true);
  select * into j from public.claim_agent_job('w1');
  perform public.park_agent_request(j.id,'w1','{missing_detail}',600);
  perform public.answer_agent_request(rid2,u1,'yes');
  select * into j from public.claim_agent_job('w1');
  assert (select string_agg(code,',' order by id) from public.request_events where request_id=rid2
    and code like 'request\_%')='request_queued,request_running,request_awaiting_user,request_queued,request_running',
    (select 'resume events: '||string_agg(code,',' order by id) from public.request_events where request_id=rid2);
  perform public.finish_agent_job(j.id,'w1',null,'agent_pipeline_failed');

  -- M: the locked expiry wrapper ends a dead question
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','dead',false,true);
  select * into j from public.claim_agent_job('w1');
  perform public.park_agent_request(j.id,'w1','{missing_detail}',600);
  update public.request_clarifications set awaiting_until = now() - interval '1 minute' where request_id=rid2;
  assert (select status from public.agent_requests where id=rid2)='awaiting_user','still marked paused before expiry';
  assert public.expire_clarifications_locked()=1,'one expired';
  assert (select status||'/'||error_code from public.agent_requests where id=rid2)='failed/clarification_expired','expired';

  -- J: another change was published while the question was open
  rid2 := public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','stale',false,true);
  select * into j from public.claim_agent_job('w1');
  perform public.park_agent_request(j.id,'w1','{missing_detail}',600);
  insert into public.builds(user_id,snapshot_id,shell_commit,runtime_version,dependency_lock_hash,status,publication_state,
    eas_update_group_id,platform,channel,created_at)
    values (u1,'10000000-0000-4000-8000-000000000001',repeat('1',40),'r','l','succeeded','published',
      '30000000-0000-4000-8000-000000000002','ios','production',now()+interval '1 minute');
  perform public.answer_agent_request(rid2,u1,'too late');
  assert (select status||'/'||error_code from public.agent_requests where id=rid2)='failed/clarification_base_changed','stale base ends the request';
  assert not exists(select 1 from public.jobs where status='queued'),'no job for a stale request';
  -- the channel is free again
  perform public.enqueue_agent_request(u1,'30000000-0000-4000-8000-000000000001','r','ios','after');
end $$;

-- N: runtime manifest hash on snapshots (null = legacy parent)
do $$
declare j public.jobs; u1 uuid := '00000000-0000-4000-8000-000000000001'; h text := repeat('a',64);
begin
  -- the column accepts only a sha256 hex string, and it cannot be changed after the insert
  perform pg_temp.fails(format($q$insert into public.app_snapshots(id,user_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,runtime_manifest_hash,status)
    values (gen_random_uuid(),%L,repeat('1',40),'r','h','l','nothex','valid')$q$,u1),'runtime_manifest_hash');
  insert into public.app_snapshots(id,user_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,runtime_manifest_hash,status)
    values ('10000000-0000-4000-8000-0000000000a1',u1,repeat('2',40),'r','h2','l',h,'valid');
  perform pg_temp.fails($q$update public.app_snapshots set runtime_manifest_hash=null where id='10000000-0000-4000-8000-0000000000a1'$q$,'snapshot_inputs_immutable');

  -- a child keeps its parent's hash exactly: a hash under a legacy parent, a missing one under a modern parent
  perform pg_temp.fails(format($q$insert into public.app_snapshots(user_id,parent_snapshot_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,runtime_manifest_hash,snapshot_manifest_hash,status)
    values (%L,'10000000-0000-4000-8000-000000000001',repeat('1',40),'r','c1','l',%L,%L,'valid')$q$,u1,h,h),'snapshot_parent_mismatch');
  perform pg_temp.fails(format($q$insert into public.app_snapshots(user_id,parent_snapshot_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,snapshot_manifest_hash,status)
    values (%L,'10000000-0000-4000-8000-0000000000a1',repeat('2',40),'r','c2','l',%L,'valid')$q$,u1,h),'snapshot_parent_mismatch');
  perform pg_temp.fails(format($q$insert into public.app_snapshots(user_id,parent_snapshot_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,runtime_manifest_hash,snapshot_manifest_hash,status)
    values (%L,'10000000-0000-4000-8000-0000000000a1',repeat('2',40),'r','c3','l',%L,%L,'valid')$q$,u1,repeat('b',64),h),'snapshot_parent_mismatch');
  insert into public.app_snapshots(id,user_id,parent_snapshot_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,runtime_manifest_hash,snapshot_manifest_hash,status)
    values ('10000000-0000-4000-8000-0000000000a2',u1,'10000000-0000-4000-8000-0000000000a1',repeat('2',40),'r','c4','l',h,h,'valid');

  -- finish_agent_job accepts a legacy child of a legacy base, and refuses one that is not the request's own child
  select * into j from public.claim_agent_job('w1');
  assert j.id is not null, 'the pending request is claimable';
  insert into public.app_snapshots(id,user_id,parent_snapshot_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,snapshot_manifest_hash,request_summary,status)
    values ('10000000-0000-4000-8000-0000000000a3',u1,'10000000-0000-4000-8000-000000000001',repeat('1',40),'r','c5','l',h,'after','valid');
  perform pg_temp.fails(format($q$select public.finish_agent_job(%L,'w1','10000000-0000-4000-8000-0000000000a2')$q$,j.id),'');
  perform public.finish_agent_job(j.id,'w1','10000000-0000-4000-8000-0000000000a3');
  assert (select status from public.agent_requests where id::text=j.payload->>'requestId')='succeeded','legacy child finishes';
end $$;

-- H: client visibility
create function pg_temp.visible(uid uuid, tbl text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute 'set local role authenticated'; perform set_config('request.jwt.claim.sub', uid::text, true);
  execute format('select count(*) from public.%I', tbl) into n; execute 'reset role'; return n;
end $$;
reset role;
select pg_temp.visible('00000000-0000-4000-8000-000000000001','request_clarifications') > 0 as owner_sees_clarification \gset
select pg_temp.visible('00000000-0000-4000-8000-000000000002','request_clarifications') = 0 as other_does_not \gset
do $$ begin
  begin perform pg_temp.visible('00000000-0000-4000-8000-000000000001','agent_request_stages'); raise exception 'stages readable'; exception when insufficient_privilege then null; end;
end $$;
select :'owner_sees_clarification' as owner, :'other_does_not' as other;
rollback;
