-- Catch-up for databases created before the runtime manifest hash was added in place to init and agent_intake.
-- A database built from scratch already has all of this, so every statement is safe to repeat.
alter table public.app_snapshots
  add column if not exists runtime_manifest_hash text
  check (runtime_manifest_hash ~ '^[a-f0-9]{64}$');

create or replace function public.guard_snapshot_parent() returns trigger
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
