// Readback and create-only conflict check for the existing accepted child.
// No new request/job/snapshot is created; the duplicate upload must be rejected.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { localServerEnv, root } from "./run-build-worker.mjs";
import { loadSnapshot } from "../apps/build-worker/src/snapshots.ts";
import { hash, readSnapshot } from "../apps/agent-worker/src/snapshot.ts";

const evidencePath = join(
  root,
  process.argv.includes("--published")
    ? "docs/mobile-publish-evidence.json"
    : "docs/agent-backend-evidence.json",
);

const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
const env = localServerEnv();

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const client = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const snapshot = await loadSnapshot(client, evidence.snapshotId, evidence.manifest.userId);
const parent = await loadSnapshot(client, evidence.parentSnapshotId, evidence.manifest.userId);
assert.equal(snapshot.row.parent_snapshot_id, parent.row.id);
assert.equal(snapshot.row.snapshot_manifest_hash, evidence.manifestHash);
assert.equal(snapshot.row.base_shell_commit, parent.row.base_shell_commit);
assert.equal(snapshot.row.runtime_version, parent.row.runtime_version);
assert.equal(snapshot.row.dependency_lock_hash, parent.row.dependency_lock_hash);
assert.notEqual(snapshot.row.source_manifest_hash, parent.row.source_manifest_hash);

const request = await client
  .from("agent_requests")
  .select("status,result_snapshot_id,base_snapshot_id")
  .eq("id", evidence.requestId)
  .single();

assert.equal(request.error, null);
assert.equal(request.data.status, "succeeded");
assert.equal(request.data.result_snapshot_id, snapshot.row.id);
assert.equal(request.data.base_snapshot_id, parent.row.id);
const job = await client.from("jobs").select("status").eq("id", evidence.jobId).single();
assert.equal(job.error, null);
assert.equal(job.data.status, "succeeded");
const builds = await client.from("builds").select("id").eq("snapshot_id", snapshot.row.id);
assert.equal(builds.error, null);
assert.equal(builds.data.length, evidence.published ? 1 : 0);

if (evidence.published) {
  assert.equal(builds.data[0].id, evidence.buildId);

  const build = await client
    .from("builds")
    .select("status,publication_state,eas_update_group_id")
    .eq("id", evidence.buildId)
    .single();

  assert.equal(build.error, null);
  assert.equal(build.data.status, "succeeded");
  assert.equal(build.data.publication_state, "published");
  assert.equal(build.data.eas_update_group_id, evidence.update.group);

  const jobs = await client
    .from("jobs")
    .select("status")
    .contains("payload", { requestId: evidence.requestId });

  assert.equal(jobs.error, null);
  assert.equal(jobs.data.length, 2);
  assert.ok(jobs.data.every((row) => row.status === "succeeded"));
}

const key = `snapshots/${snapshot.row.user_id}/${snapshot.row.id}/manifest.json`;
const object = await client.storage.from("snapshot_blobs").download(key);
assert.equal(object.error, null);
const bytes = Buffer.from(await object.data.arrayBuffer());
assert.equal(hash(bytes), evidence.manifestHash);

const duplicate = await client.storage
  .from("snapshot_blobs")
  .upload(key, bytes, { upsert: false, contentType: "application/octet-stream" });

assert.ok(duplicate.error);
assert.equal(String(duplicate.error.statusCode), "409");
const after = await client.storage.from("snapshot_blobs").download(key);
assert.equal(after.error, null);
assert.equal(hash(Buffer.from(await after.data.arrayBuffer())), evidence.manifestHash);
await readSnapshot(join(root, ".morph/snapshots", evidence.snapshotId), evidence.localManifestHash);

evidence.readback = {
  completed: new Date().toISOString(),
  requestSucceeded: true,
  jobSucceeded: true,
  parentInputsUnchanged: true,
  childSourceChanged: true,
  fullHostedHashesVerified: true,
  localHashesVerified: true,
  duplicateCreateOnlyRejected: true,
  duplicateStatusCode: 409,
  childBuildCount: builds.data.length,
};

await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + "\n");
console.log(JSON.stringify(evidence.readback));
