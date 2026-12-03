import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Tables } from "@morph/db";
import { manifestMatchesParent, type RuntimeManifest } from "@morph/validation";
import { assert, buildEnv, publicEnv, run, sha256 } from "./common.ts";
import {
  gitBlob,
  manifestOfCommit,
  validateFiles,
  writeSources,
  type loadSnapshot,
} from "./snapshots.ts";
import {
  decodeExport,
  docker,
  installWorkspace,
  warmSeed,
  runnerImage,
  runnerTempRoot,
  runContainer,
  writeExport,
} from "./runner.ts";
import { trace, traceSpan } from "./trace.ts";

type Snapshot = Awaited<ReturnType<typeof loadSnapshot>>;

export type BuildRow = Tables<"builds">;

const shellPaths = [
  "core/shell",
  "apps/shell",
  "packages/config-typescript",
  "packages/config-eslint",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".nvmrc",
];

/** Where the runner finds the manifest its typecheck must agree with (next to pnpm-lock.yaml). */
export const RUNTIME_MANIFEST_FILE = "runtime-manifest.json";

export async function materializeShell(
  repo: string,
  commit: string,
  /** The manifest of a non-legacy snapshot. The runner checks the installed dependencies against it. */
  manifest: RuntimeManifest | null = null,
): Promise<string> {
  assert(/^[a-f0-9]{40}$/.test(commit), "invalid_shell_commit");
  const root = await mkdtemp(join(await runnerTempRoot(repo), "morph-build-"));

  try {
    // Stream only allowlisted committed regular files. No .git, env, native output or workers.
    const tree = await run(
      "git",
      ["-c", `safe.directory=${repo}`, "ls-tree", "-rz", commit, "--", ...shellPaths],
      { cwd: repo },
    );

    for (const entry of tree.split("\0").filter(Boolean)) {
      const [metadata, path] = entry.split("\t");

      assert(
        metadata?.startsWith("100644 blob ") || metadata?.startsWith("100755 blob "),
        "unsupported_git_entry",
      );

      assert(
        path &&
          !path
            .split("/")
            .some((part) => part === ".." || part === ".env" || part.startsWith(".env.")),
        "unsafe_shell_path",
      );

      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), gitBlob(repo, commit, path));
    }

    // The seed is required for the baseline native scan, then replaced completely.
    const seedTree = await run(
      "git",
      ["-c", `safe.directory=${repo}`, "ls-tree", "-rz", commit, "--", "core/user-app"],
      { cwd: repo },
    );

    for (const entry of seedTree.split("\0").filter(Boolean)) {
      const [metadata, path] = entry.split("\t");

      assert(
        metadata?.startsWith("100644 blob ") &&
          path &&
          path.startsWith("core/user-app/") &&
          !path.split("/").some((part) => part.startsWith(".")),
        "unsupported_seed_entry",
      );

      await writeSources(join(root, "core/user-app"), [
        { path: path.slice("core/user-app/".length), bytes: gitBlob(repo, commit, path) },
      ]);
    }

    assert(
      (await readFile(join(root, ".nvmrc"), "utf8")).trim() === "24.22.2",
      "node_pin_mismatch",
    );

    // Only the build workspaces are installed. The committed lockfile stays byte-identical.
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      (await readFile(join(root, "pnpm-workspace.yaml"), "utf8"))
        .replace('  - "apps/*"', '  - "apps/shell"')
        .replace('  - "packages/*"', '  - "packages/config-*"'),
    );

    if (manifest) {
      await writeFile(join(root, RUNTIME_MANIFEST_FILE), JSON.stringify(manifest));
    }

    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

// This workspace has never been writable by a runner and contains only committed
// trusted files. EAS must never run in the runner volume or consume its tooling.
export async function preparePublisher(root: string) {
  const home = join(root, ".publisher-home");
  await mkdir(home, { recursive: true });

  await run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: root,
    env: { ...buildEnv(), HOME: home },
    timeoutMs: 15 * 60_000,
  });
}

export class SnapshotValidationError extends Error {
  readonly diagnostics: string;

  constructor(diagnostics: string) {
    super("snapshot_typecheck_failed"); // Worker logs may contain message; never put source data here.
    this.diagnostics = diagnostics.slice(0, 8000);
  }
}

/** Returns the snapshot's runtime manifest, derived from its shell commit; null for a legacy snapshot. */
function assertRunnable(repo: string, build: BuildRow, snapshot: Snapshot): RuntimeManifest | null {
  assert(
    snapshot.row.base_shell_commit === build.shell_commit &&
      snapshot.row.runtime_version === build.runtime_version &&
      snapshot.row.dependency_lock_hash === build.dependency_lock_hash,
    "build_snapshot_mismatch",
  );

  // Source/assets only until dependency and binary compatibility support lands.
  const seedPackage = gitBlob(repo, build.shell_commit, "core/user-app/package.json");
  const pkg = snapshot.files.find((file) => file.path === "package.json");

  assert(
    pkg &&
      seedPackage.equals(pkg.bytes) &&
      sha256(gitBlob(repo, build.shell_commit, "pnpm-lock.yaml")) === build.dependency_lock_hash,
    "native_binary_required",
  );

  validateFiles(snapshot.files);
  assert(sha256(snapshot.lock) === build.dependency_lock_hash, "lock_hash_mismatch");

  const recorded = snapshot.row.runtime_manifest_hash ?? null;

  if (recorded === null) {
    return null;
  }

  const manifest = manifestOfCommit(repo, build.shell_commit);

  assert(
    manifestMatchesParent(manifest, {
      baseShellCommit: snapshot.row.base_shell_commit,
      runtimeVersion: snapshot.row.runtime_version,
      dependencyLockHash: snapshot.row.dependency_lock_hash,
      runtimeManifestHash: recorded,
    }),
    "runtime_manifest_mismatch",
  );

  return manifest;
}

async function prepareRunnerExport(repo: string, build: BuildRow, snapshot: Snapshot) {
  const manifest = assertRunnable(repo, build, snapshot);
  const image = await traceSpan("runner_image_inspection", {}, () => runnerImage());

  const root = await traceSpan("shell_materialization", {}, () =>
    materializeShell(repo, build.shell_commit, manifest),
  );

  let snapshotRoot: string | undefined;
  const volume = `morph-work-${randomUUID()}`;
  let volumeCreated = false;

  try {
    const sourceRoot = await mkdtemp(join(await runnerTempRoot(repo), "morph-runner-source-"));
    snapshotRoot = sourceRoot;
    await writeSources(sourceRoot, snapshot.files);
    const env = publicEnv(build.public_env);
    env.EXPO_PUBLIC_MORPH_TEST_CRASH = build.test_render_failure ? "1" : "0";
    await traceSpan("runner_volume_creation", {}, () => docker(["volume", "create", volume]));
    volumeCreated = true;
    let exported;

    try {
      console.error(
        JSON.stringify({
          event: "build_stage",
          buildId: build.id,
          stage: "isolated_locked_install",
        }),
      );

      await traceSpan("runner_install", {}, async () =>
        trace("runner_seed", {
          outcome: await installWorkspace(image, volume, root, build.platform),
        }),
      );

      console.error(
        JSON.stringify({
          event: "build_stage",
          buildId: build.id,
          stage: "isolated_offline_export",
        }),
      );

      const raw = await traceSpan("runner_export", {}, () =>
        runContainer(
          image,
          volume,
          "none",
          env,
          [{ source: sourceRoot, target: "/snapshot" }],
          ["/runner/execute.mjs", "export", build.platform],
        ),
      );

      const result = JSON.parse(raw);

      if (
        ["typecheck_failed", "lint_failed", "regression_failed"].includes(result?.error) &&
        typeof result.diagnostics === "string"
      ) {
        // Only compiler codes and lint rule names are recorded; the text itself can quote source.
        trace("compiler_diagnostics", {
          stage: result.error,
          diagnostics: [
            ...new Set(
              result.diagnostics.match(/\bTS\d{3,6}\b|@typescript-eslint\/[a-z-]{1,40}/g) ?? [],
            ),
          ],
          outcome: "failed",
        });

        throw new SnapshotValidationError(result.diagnostics.slice(0, 8000));
      }

      exported = decodeExport(result, build.platform, build.runtime_version);

      trace("runner_artifacts", {
        files: exported.files.size,
        bytes: [...exported.files.values()].reduce((total, bytes) => total + bytes.length, 0),
      });
    } finally {
      await docker(["volume", "rm", volume]);
      volumeCreated = false;
    }

    return { root, env, exported, runnerImage: image };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  } finally {
    if (snapshotRoot) {
      await rm(snapshotRoot, { recursive: true, force: true });
    }

    if (volumeCreated) {
      await docker(["volume", "rm", volume]);
    }
  }
}

/** Validation-only path: no publisher setup, EAS call, or persistent remote state. */
export async function validateInRunner(repo: string, build: BuildRow, snapshot: Snapshot) {
  const prepared = await prepareRunnerExport(repo, build, snapshot);

  try {
    return {
      runnerImage: prepared.runnerImage,
      nativeManifestHash: prepared.exported.nativeManifestHash,
      artifacts: [...prepared.exported.files].map(([path, bytes]) => ({
        path,
        sha256: sha256(bytes),
        bytes: bytes.length,
      })),
    };
  } finally {
    await rm(prepared.root, { recursive: true, force: true });
  }
}

export async function prepareExport(repo: string, build: BuildRow, snapshot: Snapshot) {
  const prepared = await prepareRunnerExport(repo, build, snapshot);
  const { root, env, exported } = prepared;

  try {
    // Fresh trusted tooling: no runner config/source/node_modules crosses back.
    await traceSpan("publisher_install", {}, () => preparePublisher(root));
    const cwd = join(root, "apps/shell");
    const artifacts = await writeExport(join(cwd, "dist"), exported.files);

    return {
      root,
      cwd,
      env: buildEnv(env),
      artifacts,
      nativeManifestHash: exported.nativeManifestHash,
      runnerImage: prepared.runnerImage,
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export interface TestFile {
  /** `tests/ACn-name.test.tsx`; only the file name crosses into the runner. */
  path: string;
  content: string;
}

export interface TestFileResult {
  path: string;
  status: "passed" | "failed";
  message: string;
}

const TEST_PATH = /^tests\/(AC(?:[1-9]|1[0-2])-[a-z0-9-]{1,40}\.test\.tsx)$/;

/**
 * Runs frozen tests against a candidate snapshot, offline, in the same isolated runner as validation.
 * The runner reduces jest to one record per test file; nothing else crosses back. Anything unexpected
 * (a missing file, a protocol error) means the file did not pass.
 */
export async function testInRunner(
  repo: string,
  build: BuildRow,
  snapshot: Snapshot,
  tests: readonly TestFile[],
): Promise<TestFileResult[]> {
  const manifest = assertRunnable(repo, build, snapshot);
  assert(tests.length > 0 && tests.length <= 12, "invalid_test_set");

  const image = await traceSpan("runner_image_inspection", {}, () => runnerImage());

  const root = await traceSpan("shell_materialization", {}, () =>
    materializeShell(repo, build.shell_commit, manifest),
  );

  const staging = await runnerTempRoot(repo);
  const sourceRoot = await mkdtemp(join(staging, "morph-runner-source-"));
  const testRoot = await mkdtemp(join(staging, "morph-runner-tests-"));
  const volume = `morph-work-${randomUUID()}`;
  let volumeCreated = false;

  try {
    await writeSources(sourceRoot, snapshot.files);

    for (const file of tests) {
      const match = TEST_PATH.exec(file.path);
      assert(match && file.content.length <= 8192, "invalid_test_file");
      await writeFile(join(testRoot, match[1]!), file.content, { flag: "wx" });
    }

    await traceSpan("runner_volume_creation", {}, () => docker(["volume", "create", volume]));
    volumeCreated = true;

    await traceSpan("runner_install", {}, async () =>
      trace("runner_seed", {
        outcome: await installWorkspace(image, volume, root, build.platform),
      }),
    );

    const raw = await traceSpan("runner_tests", { tests: tests.length }, () =>
      runContainer(
        image,
        volume,
        "none",
        {},
        [
          { source: sourceRoot, target: "/snapshot" },
          { source: testRoot, target: "/tests" },
        ],
        ["/runner/execute.mjs", "test", build.platform],
        5 * 60_000,
      ),
    );

    return decodeTestResults(raw, tests);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(testRoot, { recursive: true, force: true });

    if (volumeCreated) {
      await docker(["volume", "rm", volume]);
    }
  }
}

/** Only files the controller mounted can report; each is passed or failed, and a missing one is failed. */
export function decodeTestResults(raw: string, tests: readonly TestFile[]): TestFileResult[] {
  let parsed: { files?: unknown };

  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = {};
  }

  const reported = new Map<string, TestFileResult>();

  if (Array.isArray(parsed.files)) {
    for (const item of parsed.files.slice(0, 12)) {
      if (
        item &&
        typeof item.path === "string" &&
        tests.some((file) => file.path === item.path) &&
        (item.status === "passed" || item.status === "failed") &&
        !reported.has(item.path)
      ) {
        reported.set(item.path, {
          path: item.path,
          status: item.status,
          message: typeof item.message === "string" ? item.message.slice(0, 400) : "",
        });
      }
    }
  }

  return tests.map(
    (file) => reported.get(file.path) ?? { path: file.path, status: "failed", message: "" },
  );
}

/**
 * Installs the shell's dependencies into the seed volume before any build asks for them (see installWorkspace),
 * so the first request after a start does not pay for the install. The runtime manifest is part of the seed's
 * input, so it is derived exactly as a build derives it.
 */
export async function warmRunnerSeed(repo: string, commit: string) {
  const image = await runnerImage();
  const root = await materializeShell(repo, commit, manifestOfCommit(repo, commit));

  try {
    return await traceSpan("runner_seed_warm", {}, async () => {
      const outcome = await warmSeed(image, root, "ios");
      trace("runner_seed", { outcome, warmup: true });

      return outcome;
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
