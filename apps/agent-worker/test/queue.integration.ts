import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";

const container = `morph-agent-db-${randomUUID()}`;

function sql(input: string) {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-At",
    ],
    { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

const user = "11111111-1111-4111-8111-111111111111";
const base = "22222222-2222-4222-8222-222222222222";
const build = "33333333-3333-4333-8333-333333333333";
const group = "44444444-4444-4444-8444-444444444444";
const enqueue = `select public.enqueue_agent_request('${user}', '${group}', 'v2', 'ios', 'counter');`;

test("real PostgreSQL: migration, pinning, concurrent intake/claims, parent guard, chain exclusion and terminal result", async () => {
  execFileSync(
    "docker",
    [
      "run",
      "--detach",
      "--rm",
      "--name",
      container,
      "--network",
      "none",
      "-e",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      "postgres:17",
    ],
    { stdio: "pipe" },
  );

  try {
    for (let attempt = 0; ; attempt++) {
      try {
        sql("select 1");
        break;
      } catch (error) {
        if (attempt > 100) {
          throw error;
        }

        await setTimeout(100);
      }
    }

    // Dedicated throwaway container only. Never point at a hosted database.
    sql(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$select null::uuid$$;
      create schema storage; create table storage.buckets(id text primary key, name text, public boolean);`);

    for (const file of [
      "20260910090006_init.sql",
      "20260910090007_rls.sql",
      "20261031180000_storage_and_grants.sql",
      "20261101090000_build_worker.sql",
      "20261101093000_publication_plan.sql",
      "20261101120000_agent_intake.sql",
      "20261102010000_request_publish_events.sql",
      "20261107090000_pipeline_recovery.sql",
      "20261108090000_agent_stages.sql",
      "20261109090000_awaiting_user_frees_channel.sql",
    ]) {
      sql(await readFile(new URL(`../../../supabase/migrations/${file}`, import.meta.url), "utf8"));
    }

    sql(`insert into auth.users values('${user}');
      insert into public.app_snapshots(id,user_id,base_shell_commit,runtime_version,source_manifest_hash,dependency_lock_hash,status)
      values('${base}','${user}','${"a".repeat(40)}','v2','${"b".repeat(64)}','${"c".repeat(64)}','valid');
      insert into public.builds(id,user_id,snapshot_id,shell_commit,runtime_version,dependency_lock_hash,status,publication_state,eas_update_group_id)
      values('${build}','${user}','${base}','${"a".repeat(40)}','v2','${"c".repeat(64)}','succeeded','published','${group}');`);

    assert.throws(() => sql(enqueue.replace(group, "55555555-5555-4555-8555-555555555555")));

    // Deliberately overlapping transactions: one holds the shared advisory lock.
    const first = spawn(
      "docker",
      [
        "exec",
        "-i",
        container,
        "psql",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-At",
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    let output = "";

    first.stdout.on("data", (chunk) => {
      output += chunk;
    });

    first.stdin.end(`begin; ${enqueue} select pg_sleep(0.5); commit;`);
    await setTimeout(200);
    assert.throws(() => sql(enqueue));
    await new Promise<void>((resolve) => first.on("close", () => resolve()));
    assert.match(output, /COMMIT/);
    assert.equal(sql("select count(*) from public.agent_requests where status='queued'"), "1");
    assert.equal(sql("select count(*) from public.claim_agent_job('worker-a')"), "1");
    assert.equal(sql("select count(*) from public.claim_agent_job('worker-b')"), "0");
    assert.throws(() => sql(`select public.enqueue_build('${base}', '${group}')`));
    assert.equal(sql("select count(*) from public.claim_build_job('build-worker')"), "0");
    const job = sql("select id from public.jobs where status='running'");

    assert.throws(() =>
      sql(`select public.finish_agent_job('${job}', 'worker-b', null, 'failed')`),
    );

    assert.throws(() =>
      sql(`select public.finish_agent_job('${job}', 'worker-a', '${base}', null)`),
    );

    const child = "66666666-6666-4666-8666-666666666666";

    const insert = `insert into public.app_snapshots(id,user_id,parent_snapshot_id,base_shell_commit,runtime_version,
      source_manifest_hash,dependency_lock_hash,status,request_summary,snapshot_manifest_hash)
      values('${child}','${user}','${base}','${"a".repeat(40)}','v2','${"d".repeat(64)}','${"c".repeat(64)}','valid','counter','${"e".repeat(64)}');`;

    assert.throws(() => sql(insert.replace("'v2'", "'wrong'")));
    sql(insert);

    assert.throws(() =>
      sql(`update public.app_snapshots set parent_snapshot_id=null where id='${child}'`),
    );

    sql(`select public.finish_agent_job('${job}', 'worker-a', '${child}', null)`);
    assert.equal(sql("select status from public.agent_requests"), "succeeded");
    assert.equal(sql("select count(*) from public.builds"), "1"); // No publishing/build enqueue.
    assert.equal(sql(`select base_snapshot_id from public.agent_requests`), base);
    // A newer child is never used as base: the next request pins the published mapping again.
    sql(enqueue);

    assert.equal(
      sql("select count(*) from public.agent_requests where base_snapshot_id='" + base + "'"),
      "2",
    );

    sql("select * from public.claim_agent_job('worker-c')");
    const failed = sql("select id from public.jobs where status='running'");
    sql(`select public.finish_agent_job('${failed}', 'worker-c', null, 'agent_pipeline_failed')`);
    assert.equal(sql("select count(*) from public.agent_requests where status='failed'"), "1");

    assert.equal(
      sql(
        "select has_function_privilege('authenticated', 'public.enqueue_agent_request(uuid,uuid,text,text,text,boolean,boolean)', 'execute')",
      ),
      "f",
    );

    sql(enqueue.replace("'counter');", "'counter', true);"));
    sql("select * from public.claim_agent_job('publisher-agent')");
    const publishAgentJob = sql("select id from public.jobs where status='running'");
    sql(`select public.finish_agent_job('${publishAgentJob}','publisher-agent','${child}',null)`);

    assert.equal(
      sql("select status from public.agent_requests order by created_at desc limit 1"),
      "publishing",
    );

    assert.throws(() => sql(enqueue));
    assert.throws(() => sql(`select public.enqueue_build('${base}','${group}')`));
    const buildJob = sql("select id from public.claim_build_job('publisher-worker')");

    sql(
      `select public.begin_build_publication('${buildJob}','publisher-worker','{"branch":"production","nativeManifestHash":"${"f".repeat(64)}"}')`,
    );

    sql(`select public.finish_build_job('${buildJob}','publisher-worker',null,'transport_failed')`);

    assert.equal(
      sql("select status from public.agent_requests order by created_at desc limit 1"),
      "reconcile_required",
    );

    assert.throws(() => sql(enqueue));

    const publishedBuild = sql(
      "select result_build_id from public.agent_requests order by created_at desc limit 1",
    );

    sql(
      `select public.reconcile_build_publication('${publishedBuild}', '{"group":"77777777-7777-4777-8777-777777777777","runtimeVersion":"v2","platform":"ios","branch":"production"}')`,
    );

    assert.equal(
      sql("select status from public.agent_requests order by created_at desc limit 1"),
      "succeeded",
    );

    assert.equal(sql("select count(*) > 0 from public.request_events"), "t");

    // The stage migration's own scenario: pause, answer, expiry, cancel, requeue and fencing, run as
    // service_role (the role the workers use) so a missing table grant fails here and not in production.
    sql(
      await readFile(new URL("../../../supabase/tests/agent_stages.sql", import.meta.url), "utf8"),
    );
  } finally {
    execFileSync("docker", ["rm", "--force", container], { stdio: "pipe" });
  }
});
