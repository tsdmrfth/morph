// Hosted queue/Storage integration test. No EAS calls, email or production bundle.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { localServerEnv, root } from "./run-build-worker.mjs";
import { prepareS0 } from "./prepare-s0.mjs";
import { storeS0, loadSnapshot } from "../apps/build-worker/src/snapshots.ts";

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const env = localServerEnv();

const admin = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const anon = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY, {
  auth: { persistSession: false },
});

const unwrap = (response) => {
  assert.equal(response.error, null, response.error?.message);

  return response.data;
};

const checks = [];

const check = (value, label) => {
  assert.ok(value, label);
  checks.push(label);
};

const ids = [];
const objects = [];
let snapshot;

try {
  const pending = unwrap(
    await admin.from("jobs").select("id").eq("type", "build").in("status", ["queued", "running"]),
  );

  assert.equal(
    pending.length,
    0,
    "Stop existing build jobs before running isolated queue smoke test",
  );

  for (let i = 0; i < 2; i++) {
    const created = unwrap(
      await admin.auth.admin.createUser({
        email: `morph-build-smoke-${randomUUID()}@example.com`,
        email_confirm: true,
      }),
    );

    ids.push(created.user.id);
  }

  const inventory = prepareS0(process.argv[2] || "HEAD", root);
  snapshot = await storeS0(admin, root, inventory, ids[0]);
  const base = `snapshots/${ids[0]}/${snapshot.id}`;

  objects.push(
    ...inventory.sourceFiles.map((file) => `${base}/source/${file.path}`),
    `${base}/manifest.json`,
    `${base}/pnpm-lock.yaml`,
  );

  check(
    (await storeS0(admin, root, inventory, ids[0])).id === snapshot.id,
    "S0 registration is idempotent and verifies existing blobs",
  );

  check(
    (await loadSnapshot(admin, snapshot.id, ids[0])).files.length === inventory.sourceFiles.length,
    "Storage snapshot roundtrip verifies every source and lock hash",
  );

  check(
    !!(
      await admin.storage
        .from("snapshot_blobs")
        .upload(objects[0], Buffer.from("overwrite"), { upsert: false })
    ).error,
    "snapshot upload refuses replacement",
  );

  const other = unwrap(
    await admin
      .from("app_snapshots")
      .insert({
        user_id: ids[1],
        base_shell_commit: snapshot.base_shell_commit,
        runtime_version: snapshot.runtime_version,
        dependency_lock_hash: snapshot.dependency_lock_hash,
        source_manifest_hash: snapshot.source_manifest_hash,
        status: "valid",
      })
      .select()
      .single(),
  );

  check(
    !!(
      await admin
        .from("app_snapshots")
        .update({ source_manifest_hash: "0".repeat(64) })
        .eq("id", snapshot.id)
    ).error,
    "DB rejects snapshot input mutation",
  );

  const enqueue = async (id, extra = {}) =>
    unwrap(
      await admin.rpc("enqueue_build", {
        p_snapshot_id: id,
        p_expected_group_id: randomUUID(),
        p_public_env: {
          EXPO_PUBLIC_SUPABASE_URL: env.SUPABASE_URL,
          EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
            env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY,
        },
        ...extra,
      }),
    );

  const first = await enqueue(snapshot.id);
  await enqueue(other.id);

  check(
    !!(await admin.from("builds").update({ runtime_version: "changed" }).eq("id", first)).error,
    "DB rejects build/snapshot mismatch",
  );

  check(
    !!(await admin.from("builds").update({ test_render_failure: true }).eq("id", first)).error,
    "DB rejects build fixture mutation",
  );

  const claimed = (
    await Promise.all(
      ["smoke-a", "smoke-b"].map((p_worker_id) => admin.rpc("claim_build_job", { p_worker_id })),
    )
  ).flatMap(unwrap);

  check(claimed.length === 1, "concurrent workers claim one production job globally");
  const job = claimed[0];

  const build = unwrap(
    await admin.from("builds").select("*").eq("id", job.payload.buildId).single(),
  );

  check(
    !!(
      await admin.rpc("begin_build_publication", {
        p_job_id: job.id,
        p_worker_id: "wrong-owner",
        p_plan: { branch: "production" },
      })
    ).error,
    "publication requires claim ownership",
  );

  unwrap(
    await admin.rpc("begin_build_publication", {
      p_job_id: job.id,
      p_worker_id: job.locked_by,
      p_plan: { branch: "production", artifacts: [] },
    }),
  );

  check(
    !!(
      await admin
        .from("builds")
        .update({ publication_plan: { branch: "changed" } })
        .eq("id", build.id)
    ).error,
    "checked publication plan is immutable",
  );

  unwrap(
    await admin.rpc("finish_build_job", {
      p_job_id: job.id,
      p_worker_id: job.locked_by,
      p_error_code: "simulated_eas_timeout",
    }),
  );

  const failed = unwrap(
    await admin.from("builds").select("publication_state").eq("id", build.id).single(),
  );

  check(
    failed.publication_state === "reconcile_required",
    "ambiguous EAS outcome requires reconciliation",
  );

  check(
    unwrap(await admin.rpc("claim_build_job", { p_worker_id: "smoke-blocked" })).length === 0,
    "unresolved EAS outcome blocks new production claims",
  );

  const group = randomUUID();

  unwrap(
    await admin.rpc("reconcile_build_publication", {
      p_build_id: build.id,
      p_result: {
        group,
        runtimeVersion: build.runtime_version,
        platform: build.platform,
        branch: "production",
      },
    }),
  );

  const next = unwrap(await admin.rpc("claim_build_job", { p_worker_id: "smoke-next" }));

  check(
    next.length === 1 && next[0].payload.buildId !== build.id,
    "reconciliation unblocks the next queued build",
  );

  unwrap(
    await admin.rpc("finish_build_job", {
      p_job_id: next[0].id,
      p_worker_id: "smoke-next",
      p_error_code: "simulated_export_failure",
    }),
  );

  const prepublish = unwrap(
    await admin
      .from("builds")
      .select("publication_state")
      .eq("id", next[0].payload.buildId)
      .single(),
  );

  check(prepublish.publication_state === "none", "export failure does not create an EAS mapping");
  const rollback = await enqueue(build.snapshot_id, { p_source_build_id: build.id });
  const rollbackBuild = unwrap(await admin.from("builds").select("*").eq("id", rollback).single());

  check(
    rollbackBuild.operation === "republish" &&
      rollbackBuild.source_build_id === build.id &&
      rollbackBuild.snapshot_id === build.snapshot_id &&
      rollbackBuild.eas_update_group_id === null,
    "republish creates a separate pinned build for the same snapshot",
  );

  check(
    !!(await anon.rpc("claim_build_job", { p_worker_id: "anonymous" })).error,
    "anonymous client cannot call worker RPC",
  );

  check(
    !!(await anon.storage.from("snapshot_blobs").download(objects[0])).error,
    "snapshot sources remain private",
  );

  // Fresh corrupt fixture avoids CDN caching an earlier valid immutable object.
  const corruptBase = `snapshots/${ids[1]}/${other.id}`;
  const original = await loadSnapshot(admin, snapshot.id, ids[0]);

  for (const object of [
    {
      key: "manifest.json",
      bytes: Buffer.from(
        JSON.stringify({ ...original.manifest, userId: ids[1], snapshotId: other.id }),
      ),
    },
    { key: "pnpm-lock.yaml", bytes: original.lock },
    ...original.files.map((file, i) => ({
      key: `source/${file.path}`,
      bytes: i === 0 ? Buffer.from("corrupted") : file.bytes,
    })),
  ]) {
    const key = `${corruptBase}/${object.key}`;
    objects.push(key);
    unwrap(await admin.storage.from("snapshot_blobs").upload(key, object.bytes, { upsert: false }));
  }

  await assert.rejects(loadSnapshot(admin, other.id, ids[1]), /snapshot_integrity_or_size/);
  checks.push("worker rejects corrupted stored source bytes");

  console.log(
    JSON.stringify(
      {
        checks: checks.length,
        passed: checks,
        note: "Disposable test records; no EAS publication",
      },
      null,
      2,
    ),
  );
} finally {
  if (objects.length) {
    unwrap(await admin.storage.from("snapshot_blobs").remove(objects));
  }

  if (ids.length) {
    unwrap(await admin.from("jobs").delete().in("user_id", ids));
    unwrap(await admin.from("builds").delete().in("user_id", ids));
    unwrap(await admin.from("app_snapshots").delete().in("user_id", ids));

    for (const id of ids) {
      unwrap(await admin.auth.admin.deleteUser(id));
    }
  }
}
