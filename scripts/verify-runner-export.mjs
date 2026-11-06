// Real S0 pipeline without Supabase/EAS credentials, DB writes or publication.
import process from "node:process";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { prepareS0 } from "./prepare-s0.mjs";
import { gitBlob } from "../apps/build-worker/src/snapshots.ts";
import { prepareExport } from "../apps/build-worker/src/materialize.ts";

const repo = fileURLToPath(new URL("../", import.meta.url));
const inventory = prepareS0(process.argv[2] || "HEAD", repo);

const snapshot = {
  row: {
    base_shell_commit: inventory.shellCommit,
    runtime_version: inventory.runtimeVersion,
    dependency_lock_hash: inventory.dependencyLockHash,
  },
  files: inventory.sourceFiles.map((file) => ({
    ...file,
    bytes: gitBlob(repo, inventory.shellCommit, `core/user-app/${file.path}`),
  })),
  lock: gitBlob(repo, inventory.shellCommit, "pnpm-lock.yaml"),
};

const build = {
  id: "local-isolation-check",
  shell_commit: inventory.shellCommit,
  runtime_version: inventory.runtimeVersion,
  dependency_lock_hash: inventory.dependencyLockHash,
  platform: "ios",
  test_render_failure: false,
  public_env: {
    EXPO_PUBLIC_SUPABASE_URL: "https://isolation-test.supabase.co",
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_isolation_test",
  },
};

if (process.versions.node !== "24.22.2") {
  throw new Error("Use Node 24.22.2");
}

const exported = await prepareExport(repo, build, snapshot);

try {
  console.log(
    JSON.stringify(
      {
        runnerImage: exported.runnerImage,
        nativeManifestHash: exported.nativeManifestHash,
        artifacts: exported.artifacts,
        published: false,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(exported.root, { recursive: true, force: true });
}
