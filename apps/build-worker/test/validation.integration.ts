// Explicit real-Docker regression: compiler feedback must never prepare a publisher.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gitBlob } from "../src/snapshots.ts";
import { sha256 } from "../src/common.ts";
import { validateInRunner, SnapshotValidationError, type BuildRow } from "../src/materialize.ts";
import type { loadSnapshot } from "../src/snapshots.ts";

test(
  "isolated typecheck failure returns bounded repair feedback and no valid artifacts",
  { timeout: 600_000 },
  async () => {
    const repo = fileURLToPath(new URL("../../../", import.meta.url));
    const commit = "1110a4b59566544c10d3166e9caa54b242b94f8c";
    const lock = gitBlob(repo, commit, "pnpm-lock.yaml");

    const paths = execFileSync(
      "git",
      ["ls-tree", "-rz", "--name-only", commit, "--", "core/user-app"],
      { cwd: repo },
    )
      .toString()
      .split("\0")
      .filter(Boolean);

    const files = paths
      .map((path) => ({
        path: path.slice("core/user-app/".length),
        bytes: path.endsWith("/src/App.tsx")
          ? Buffer.from(
              'const count: number = "invalid"; export default function App() { return count; }',
            )
          : gitBlob(repo, commit, path),
        sha256: "",
      }))
      .map((file) => ({ ...file, sha256: sha256(file.bytes) }));

    const snapshot = {
      row: {
        base_shell_commit: commit,
        runtime_version: "morph-sdk58-v2",
        dependency_lock_hash: sha256(lock),
      },
      files,
      lock,
    } as Awaited<ReturnType<typeof loadSnapshot>>;

    const build = {
      id: "local-invalid-typecheck",
      shell_commit: commit,
      runtime_version: "morph-sdk58-v2",
      dependency_lock_hash: sha256(lock),
      platform: "ios",
      test_render_failure: false,
      public_env: {
        EXPO_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
      },
    } as BuildRow;

    await assert.rejects(validateInRunner(repo, build, snapshot), (error) => {
      assert.ok(error instanceof SnapshotValidationError);
      assert.equal(error.message, "snapshot_typecheck_failed");
      assert.ok(error.diagnostics.length <= 8000);
      assert.match(error.diagnostics, /TS2322/);

      return true;
    });
  },
);
