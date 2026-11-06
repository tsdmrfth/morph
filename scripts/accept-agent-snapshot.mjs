// Local acceptance: read the persistent S0; run the real SDK; create only a local snapshot.
// Never enqueue, insert/upload remotely, publish, or invoke EAS.
import process from "node:process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { localServerEnv, root } from "./run-build-worker.mjs";
import { loadSnapshot, gitBlob } from "../apps/build-worker/src/snapshots.ts";
import { validateInRunner, SnapshotValidationError } from "../apps/build-worker/src/materialize.ts";
import { runnerImage } from "../apps/build-worker/src/runner.ts";
import { agentAuth } from "../apps/agent-worker/src/auth.ts";
import { runClaude } from "../apps/agent-worker/src/claude.ts";
import { generateSnapshot, RepairableValidationError } from "../apps/agent-worker/src/workflow.ts";
import { hash, inventory, readSnapshot } from "../apps/agent-worker/src/snapshot.ts";

if (process.versions.node !== "24.22.2") {
  throw new Error("Use Node 24.22.2");
}

const snapshotId = "16c06b91-b746-42b2-9643-860699429b83";
const shellCommit = "1110a4b59566544c10d3166e9caa54b242b94f8c";
const auth = agentAuth(process.env, true);
await runnerImage(); // Fail before spending tokens if the isolated runner is unavailable.
const env = localServerEnv();

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const client = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const response = await client.from("app_snapshots").select("user_id").eq("id", snapshotId).single();

if (response.error || !response.data) {
  throw new Error("parent_snapshot_unavailable");
}

const stored = await loadSnapshot(client, snapshotId, response.data.user_id);

if (
  stored.manifest.baseShellCommit !== shellCommit ||
  stored.manifest.runtimeVersion !== "morph-sdk58-v2" ||
  !stored.lock.equals(gitBlob(root, shellCommit, "pnpm-lock.yaml"))
) {
  throw new Error("unexpected_s0");
}

const parent = { ...stored.manifest, files: stored.files, lock: stored.lock };
const contract = await readFile(join(root, "packages/shell-api/src/index.d.ts"));
const started = new Date().toISOString();

const result = await generateSnapshot({
  parent,
  contract,
  outputRoot: join(root, ".morph/snapshots"),
  request: "S0 ekranına sayaç ekle",
  edit: async (workspace, model, prompt) => {
    console.error(JSON.stringify({ stage: "agent_edit", model }));
    await runClaude(workspace, auth, model, prompt);
  },
  validate: async (files) => {
    console.error(JSON.stringify({ stage: "isolated_validation" }));
    const sourceFiles = inventory(files);
    const sourceManifestHash = hash(JSON.stringify(sourceFiles));

    try {
      return await validateInRunner(
        root,
        {
          id: "local-agent-acceptance",
          shell_commit: shellCommit,
          runtime_version: parent.runtimeVersion,
          dependency_lock_hash: parent.dependencyLockHash,
          platform: "ios",
          test_render_failure: false,
          public_env: {
            EXPO_PUBLIC_SUPABASE_URL: "https://agent-acceptance.supabase.co",
            EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_agent_acceptance",
          },
        },
        {
          ...stored,
          row: { ...stored.row, source_manifest_hash: sourceManifestHash },
          manifest: { ...stored.manifest, sourceFiles, sourceManifestHash },
          files: files.map((file) => ({ ...file, sha256: hash(file.bytes) })),
        },
      );
    } catch (error) {
      if (error instanceof SnapshotValidationError) {
        throw new RepairableValidationError(error.diagnostics);
      }

      throw error;
    }
  },
});

const verified = await readSnapshot(result.root, result.manifestHash);

if (
  verified.manifest.parentSnapshotId !== snapshotId ||
  verified.manifest.sourceManifestHash === parent.sourceManifestHash
) {
  throw new Error("child_snapshot_acceptance_failed");
}

const evidence = {
  schemaVersion: 1,
  started,
  completed: new Date().toISOString(),
  node: process.versions.node,
  sdk: "0.3.316",
  authMode: auth.mode,
  parentSource: "verified private Storage and DB read-only",
  parentSnapshotId: snapshotId,
  parentSourceManifestHash: parent.sourceManifestHash,
  snapshot: result.manifest,
  manifestHash: result.manifestHash,
  contractHash: hash(contract),
  contractVersion: "v1-declaration-only; legacy-v0-parent-no-adapters",
  attempts: result.attempts,
  validation: result.validation,
  localArtifact: result.root.slice(root.length),
  hostedWrites: false,
  published: false,
  deployed: false,
};

await writeFile(
  join(root, "docs/agent-snapshot-evidence.json"),
  JSON.stringify(evidence, null, 2) + "\n",
);

console.log(JSON.stringify(evidence, null, 2));
