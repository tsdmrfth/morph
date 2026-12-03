-- Initial application schema.

create table user_apps (
  user_id uuid primary key references auth.users (id) on delete cascade,
  active_runtime_version text not null,
  updated_at timestamptz not null default now()
);

create table app_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  parent_snapshot_id uuid references app_snapshots (id),
  base_shell_commit text not null,
  runtime_version text not null,
  source_manifest_hash text not null,
  dependency_lock_hash text not null,
  -- sha256 of the runtime manifest derived from the shell commit; null for a legacy snapshot.
  runtime_manifest_hash text check (runtime_manifest_hash ~ '^[a-f0-9]{64}$'),
  status text not null check (status in ('valid', 'invalid')),
  request_summary text,
  created_at timestamptz not null default now()
);

create index app_snapshots_user_id_idx on app_snapshots (user_id);

create table builds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  snapshot_id uuid not null references app_snapshots (id),
  shell_commit text not null,
  runtime_version text not null,
  dependency_lock_hash text not null,
  status text not null check (status in ('queued', 'running', 'succeeded', 'failed')),
  eas_update_group_id text,
  logs_url text,
  created_at timestamptz not null default now()
);

create index builds_user_id_idx on builds (user_id);
create index builds_snapshot_id_idx on builds (snapshot_id);

create table jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null check (type in ('agent', 'build')),
  status text not null check (status in ('queued', 'running', 'succeeded', 'failed')),
  payload jsonb not null default '{}'::jsonb,
  attempt integer not null default 0,
  available_at timestamptz not null default now(),
  locked_by text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index jobs_claim_idx on jobs (available_at) where status = 'queued';

-- At most one running job per user, enforced at the database level.
create unique index jobs_one_running_per_user
  on jobs (user_id) where status = 'running';
