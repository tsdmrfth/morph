// Operator-only shell upgrade. Preserve the sources mapped to the explicit EAS
// head, creating a new immutable root because a child cannot change shell commit.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { localServerEnv, root } from "./run-build-worker.mjs";
import { prepareS0 } from "./prepare-s0.mjs";
import { assert, result, sha256, uuid } from "../apps/build-worker/src/common.ts";
import { materializeShell, preparePublisher } from "../apps/build-worker/src/materialize.ts";
import { eas, selectChannel } from "../apps/build-worker/src/eas.ts";
import { gitBlob, loadSnapshot } from "../apps/build-worker/src/snapshots.ts";
import { processBuild } from "../apps/build-worker/src/worker.ts";

const [commit, expectedGroup, evidenceFile = "mobile-panel-touch-evidence.json"] =
  process.argv.slice(2);

assert(
  commit &&
    expectedGroup &&
    [4, 5].includes(process.argv.length) &&
    /^[a-z0-9-]+\.json$/.test(evidenceFile),
  "usage:commit_expected-group_optional-evidence-file",
);

uuid(expectedGroup);
const env = localServerEnv();
const inventory = prepareS0(commit);

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const client = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const evidencePath = join(root, "docs", evidenceFile);

const previous = JSON.parse(
  await readFile(join(root, "docs/mobile-publish-evidence.json"), "utf8"),
);

const publisher = await materializeShell(root, inventory.shellCommit);

try {
  await preparePublisher(publisher);

  const head = selectChannel(
    JSON.parse(
      await eas(join(publisher, "apps/shell"), [
        "channel:view",
        "production",
        "--json",
        "--non-interactive",
      ]),
    ),
    "ios",
    inventory.runtimeVersion,
  );

  assert(head.group === expectedGroup, "eas_head_changed");

  const activeBuild = result(
    await client
      .from("builds")
      .select("*")
      .eq("eas_update_group_id", head.group)
      .eq("user_id", previous.manifest.userId)
      .eq("platform", "ios")
      .eq("runtime_version", inventory.runtimeVersion)
      .eq("status", "succeeded")
      .eq("publication_state", "published")
      .single(),
  );

  assert(activeBuild, "unmapped_head");
  const source = await loadSnapshot(client, activeBuild.snapshot_id, activeBuild.user_id);
  assert(source.row.base_shell_commit !== inventory.shellCommit, "shell_already_current");

  assert(
    source.row.dependency_lock_hash === inventory.dependencyLockHash &&
      source.lock.equals(gitBlob(root, inventory.shellCommit, "pnpm-lock.yaml")) &&
      source.files
        .find((file) => file.path === "package.json")
        ?.bytes.equals(gitBlob(root, inventory.shellCommit, "core/user-app/package.json")),
    "native_binary_required",
  );

  const snapshotId = randomUUID();

  const manifest = {
    schemaVersion: 1,
    snapshotId,
    userId: activeBuild.user_id,
    baseShellCommit: inventory.shellCommit,
    runtimeVersion: inventory.runtimeVersion,
    dependencyLockHash: inventory.dependencyLockHash,
    sourceManifestHash: source.manifest.sourceManifestHash,
    sourceFiles: source.manifest.sourceFiles,
  };

  const bytes = Buffer.from(JSON.stringify(manifest));

  const evidence = {
    started: new Date().toISOString(),
    shellCommit: inventory.shellCommit,
    runtimeVersion: inventory.runtimeVersion,
    expectedGroup,
    sourceBuildId: activeBuild.id,
    sourceSnapshotId: source.row.id,
    snapshotId,
    sourceManifestHash: manifest.sourceManifestHash,
    manifestHash: sha256(bytes),
    sourceContentPreserved: true,
    published: false,
    deviceAcceptance: false,
  };

  // Save identifiers before any persistent operation; no automatic retry after ambiguity.
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" });
  const prefix = `snapshots/${manifest.userId}/${snapshotId}`;

  for (const file of [
    ...source.files.map((file) => ({ path: `source/${file.path}`, bytes: file.bytes })),
    { path: "pnpm-lock.yaml", bytes: source.lock },
    { path: "manifest.json", bytes },
  ]) {
    const key = `${prefix}/${file.path}`;

    result(
      await client.storage
        .from("snapshot_blobs")
        .upload(key, file.bytes, { upsert: false, contentType: "application/octet-stream" }),
    );

    const downloaded = result(await client.storage.from("snapshot_blobs").download(key));

    assert(
      sha256(new Uint8Array(await downloaded.arrayBuffer())) === sha256(file.bytes),
      "storage_readback_mismatch",
    );
  }

  result(
    await client.from("app_snapshots").insert({
      id: snapshotId,
      user_id: manifest.userId,
      base_shell_commit: inventory.shellCommit,
      runtime_version: inventory.runtimeVersion,
      dependency_lock_hash: inventory.dependencyLockHash,
      source_manifest_hash: manifest.sourceManifestHash,
      snapshot_manifest_hash: evidence.manifestHash,
      status: "valid",
      request_summary: `Shell upgrade; unchanged source from ${source.row.id}`,
    }),
  );

  await loadSnapshot(client, snapshotId, manifest.userId);

  evidence.buildId = result(
    await client.rpc("enqueue_build", {
      p_snapshot_id: snapshotId,
      p_expected_group_id: expectedGroup,
      p_platform: "ios",
      p_public_env: {
        EXPO_PUBLIC_SUPABASE_URL: env.SUPABASE_URL,
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY,
      },
    }),
  );

  await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + "\n");

  console.log(
    JSON.stringify({ event: "shell_upgrade_enqueued", snapshotId, buildId: evidence.buildId }),
  );

  const workerId = `shell-touch-fix-${randomUUID()}`;
  const claimed = result(await client.rpc("claim_build_job", { p_worker_id: workerId }));

  if (claimed?.[0]) {
    assert(claimed[0].payload.buildId === evidence.buildId, "unexpected_claimed_build");
    await processBuild(client, root, claimed[0], workerId);
  }

  // An already-running local consumer may win the atomic claim.
  for (let attempt = 0; attempt < 900; attempt++) {
    const build = result(
      await client
        .from("builds")
        .select("status,publication_state,publication_result,error_code")
        .eq("id", evidence.buildId)
        .single(),
    );

    assert(
      !["failed", "reconcile_required"].includes(build.publication_state) &&
        build.status !== "failed",
      "upgrade_build_failed_or_unresolved",
    );

    if (build.status === "succeeded" && build.publication_state === "published") {
      evidence.published = true;
      evidence.completed = new Date().toISOString();
      evidence.update = build.publication_result;
      await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + "\n");

      console.log(
        JSON.stringify({
          event: "shell_upgrade_published",
          buildId: evidence.buildId,
          updateId: evidence.update.id,
          group: evidence.update.group,
        }),
      );

      break;
    }

    await setTimeout(1000);
  }

  assert(evidence.published, "upgrade_wait_timeout_do_not_requeue");
} finally {
  await rm(publisher, { recursive: true, force: true });
}
