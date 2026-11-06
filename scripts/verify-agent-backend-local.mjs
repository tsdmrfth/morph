// Local integration regression, not hosted acceptance. Auth/DB/Storage/EAS are
// explicit test doubles; the previously approved model output is replayed.
// Static validation, workspace tools, sealed snapshots and Docker export are real.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryService } from "../apps/agent-worker/test/memory-service.ts";
import { readSnapshot, hash } from "../apps/agent-worker/src/snapshot.ts";
import { consumeAgentJob } from "../apps/agent-worker/src/consumer.ts";
import { backendHandler } from "../apps/backend-api/src/index.ts";
import { gitBlob, loadSnapshot } from "../apps/build-worker/src/snapshots.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

if (process.versions.node !== "24.22.2") {
  throw new Error("Use Node 24.22.2");
}

const started = new Date().toISOString();

const original = await readSnapshot(
  join(root, ".morph/snapshots/49d4cb53-3430-4406-b766-12882d1124fa"),
  "f6ff740cd7ba0679b47e38b12e6f49fe12bca759182227a0350d8a557d379a78",
);

const recorded = JSON.parse(await readFile(join(root, "docs/s0-source-1110a4b.json"), "utf8"));

const manifest = {
  schemaVersion: 1,
  snapshotId: original.manifest.parentSnapshotId,
  userId: original.manifest.userId,
  baseShellCommit: original.manifest.baseShellCommit,
  runtimeVersion: original.manifest.runtimeVersion,
  sourceManifestHash: recorded.sourceManifestHash,
  sourceFiles: recorded.sourceFiles,
  dependencyLockHash: original.manifest.dependencyLockHash,
};

const service = new MemoryService();
service.owner = manifest.userId;

service.rows.set("app_snapshots", [
  {
    id: manifest.snapshotId,
    user_id: manifest.userId,
    parent_snapshot_id: null,
    snapshot_manifest_hash: null,
    base_shell_commit: manifest.baseShellCommit,
    runtime_version: manifest.runtimeVersion,
    source_manifest_hash: manifest.sourceManifestHash,
    dependency_lock_hash: manifest.dependencyLockHash,
    status: "valid",
  },
]);

const prefix = `snapshots/${manifest.userId}/${manifest.snapshotId}`;
service.objects.set(`${prefix}/manifest.json`, Buffer.from(JSON.stringify(manifest)));
service.objects.set(`${prefix}/pnpm-lock.yaml`, original.lock);

for (const file of manifest.sourceFiles) {
  const bytes = gitBlob(root, manifest.baseShellCommit, `core/user-app/${file.path}`);
  assert.equal(hash(bytes), file.sha256);
  service.objects.set(`${prefix}/source/${file.path}`, bytes);
}

const group = "d17fa62c-aaa6-4b71-ad7c-05286052fd95";

service.rows.set("builds", [
  {
    id: "23ac25e1-9c4c-4d96-9d0a-39775f437f21",
    user_id: manifest.userId,
    snapshot_id: manifest.snapshotId,
    shell_commit: manifest.baseShellCommit,
    runtime_version: manifest.runtimeVersion,
    dependency_lock_hash: manifest.dependencyLockHash,
    platform: "ios",
    status: "succeeded",
    publication_state: "published",
    eas_update_group_id: group,
    test_render_failure: false,
  },
]);

const head = async () => ({ group, branch: "production" });
const handler = backendHandler({ client: service.client, head });

const intake = await handler(
  new Request("http://localhost/requests", {
    method: "POST",
    headers: { Authorization: "Bearer fixture" },
    body: JSON.stringify({
      request: "S0 ekranına sayaç ekle",
      updateGroupId: group,
      platform: "ios",
      runtimeVersion: manifest.runtimeVersion,
    }),
  }),
);

assert.equal(intake.status, 202);

const output = await consumeAgentJob(service.client, "local-integration", {
  repo: root,
  outputRoot: join(root, ".morph/snapshots"),
  head,
  publicEnv: {
    EXPO_PUBLIC_SUPABASE_URL: "https://agent-acceptance.supabase.co",
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_agent_acceptance",
  },
  edit: async (workspace) => {
    for (const file of original.files) {
      if (file.path.startsWith("src/")) {
        await workspace.writeFile(`user-app/${file.path}`, file.bytes.toString());
      }
    }
  },
});

assert.ok(output);
const stored = await loadSnapshot(service.client, output.snapshotId, manifest.userId);
assert.equal(stored.row.parent_snapshot_id, manifest.snapshotId);
assert.equal(stored.manifest.sourceManifestHash, original.manifest.sourceManifestHash);

const polled = await handler(
  new Request(`http://localhost/requests/${output.requestId}`, {
    headers: { Authorization: "Bearer fixture" },
  }),
);

assert.equal((await polled.json()).status, "succeeded");
assert.equal(service.rows.get("builds").length, 1);

const evidence = {
  schemaVersion: 1,
  started,
  completed: new Date().toISOString(),
  node: process.versions.node,
  mode: "local-regression-fixture-services-replayed-approved-model-output",
  real: [
    "backendHandler",
    "consumeAgentJob",
    "scoped workspace",
    "static validation",
    "validateInRunner",
    "sealed snapshot",
    "create-only upload/readback code",
  ],
  fixtures: ["auth", "DB", "private Storage", "EAS head", "agent edit replay"],
  ...output,
  hostedWrites: false,
  newProviderCall: false,
  published: false,
  deployed: false,
  hostedAcceptanceComplete: false,
};

await writeFile(
  join(root, "docs/agent-backend-local-evidence.json"),
  JSON.stringify(evidence, null, 2) + "\n",
);

console.log(JSON.stringify(evidence, null, 2));
