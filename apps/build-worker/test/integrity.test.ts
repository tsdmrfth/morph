import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEnv, publicEnv, run, sha256 } from "../src/common.ts";
import { validateFiles } from "../src/snapshots.ts";
import { materializeShell, RUNTIME_MANIFEST_FILE } from "../src/materialize.ts";
import { BOOTSTRAP_GROUP, easEnv, selectChannel, selectUpdate } from "../src/eas.ts";
import type { BuildRow } from "../src/materialize.ts";

const files = [
  { path: "package.json", sha256: "a".repeat(64) },
  { path: "src/App.tsx", sha256: "b".repeat(64) },
];

test("snapshot rejects traversal, hidden paths, duplicates and unsorted manifests", () => {
  validateFiles(files);

  for (const path of [
    "../outside",
    "src/../../outside",
    "/absolute",
    "src\\outside",
    ".env",
    "src/.env.local",
    "src//file",
    "node_modules/x",
    "ios/config",
  ]) {
    assert.throws(() => validateFiles([{ path, sha256: "c".repeat(64) }, ...files]));
  }

  assert.throws(() => validateFiles([...files, files[1]!]));
  assert.throws(() => validateFiles([...files].reverse()));
});

test("public env rejects server credentials and build subprocesses do not inherit secrets", () => {
  const before = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SECRET_KEY = "private-test-value";

  try {
    assert.equal(buildEnv().SUPABASE_SECRET_KEY, undefined);
    assert.equal(buildEnv().HOME, "/nonexistent");
    assert.equal(buildEnv().EXPO_PUBLIC_MORPH_TEST_CRASH, undefined);

    assert.throws(() =>
      publicEnv({
        EXPO_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_secret_x",
      }),
    );

    assert.throws(() =>
      publicEnv({
        EXPO_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
        EXPO_PUBLIC_MORPH_TEST_CRASH: "1",
      }),
    );
  } finally {
    if (before === undefined) {
      delete process.env.SUPABASE_SECRET_KEY;
    } else {
      process.env.SUPABASE_SECRET_KEY = before;
    }
  }
});

const id = "11111111-1111-4111-8111-111111111111";

test("consecutive validations keep runner overlays out of shared public configuration", () => {
  const shared = Object.freeze({
    EXPO_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
  });

  for (const fixture of ["0", "1", "0"]) {
    const runner = publicEnv(shared);
    runner.EXPO_PUBLIC_MORPH_TEST_CRASH = fixture;
    assert.equal(runner.EXPO_PUBLIC_MORPH_TEST_CRASH, fixture);
    assert.equal(Object.keys(shared).length, 2);
    assert.equal(publicEnv(shared).EXPO_PUBLIC_MORPH_TEST_CRASH, undefined);
  }
});

const build = { id, platform: "ios", runtime_version: "morph-sdk58-v2" } as BuildRow;

test("EAS result requires the exact build identity, runtime, branch and platform", () => {
  const update = {
    id,
    group: id,
    branch: "actual-branch",
    platform: "ios",
    runtimeVersion: build.runtime_version,
    message: `morph-build:${id}`,
  };

  assert.equal(selectUpdate([update], build, "actual-branch").group, id);

  for (const patch of [
    { message: "other" },
    { platform: "android" },
    { runtimeVersion: "v1" },
    { branch: "production" },
    { isRollBackToEmbedded: true },
  ]) {
    assert.throws(() => selectUpdate([{ ...update, ...patch }], build, "actual-branch"));
  }

  assert.throws(() => selectUpdate([update, update], build, "actual-branch"));
});

test("channel follows its branch mapping and selects compatible runtime/platform", () => {
  const channel = {
    currentPage: {
      name: "production",
      isPaused: false,
      branchMapping: JSON.stringify({
        version: 0,
        data: [{ branchId: id, branchMappingLogic: "true" }],
      }),
      updateBranches: [
        {
          id,
          name: "actual-branch",
          updateGroups: [
            [
              {
                group: "22222222-2222-4222-8222-222222222222",
                platform: "ios",
                runtime: { version: "v3" },
              },
              { group: id, platform: "ios", runtime: { version: "morph-sdk58-v2" } },
            ],
          ],
        },
      ],
    },
  };

  assert.deepEqual(selectChannel(channel, "ios", build.runtime_version), {
    branch: "actual-branch",
    group: id,
  });

  // A runtime/platform without a head can only be published with the explicit bootstrap group.
  assert.equal(selectChannel(channel, "android", build.runtime_version).group, BOOTSTRAP_GROUP);
  assert.equal(selectChannel(channel, "ios", "morph-sdk58-v9").group, BOOTSTRAP_GROUP);

  channel.currentPage.branchMapping = JSON.stringify({
    version: 0,
    data: [{ branchId: id, branchMappingLogic: "rollout" }],
  });

  assert.throws(() => selectChannel(channel, "ios", build.runtime_version));
});

test("republish raw GraphQL output preserves the same strict identity checks", () => {
  const raw = {
    id,
    group: id,
    branch: { name: "actual-branch" },
    platform: "ios",
    runtime: { version: build.runtime_version },
    message: `morph-build:${id}`,
    isRollBackToEmbedded: false,
  };

  assert.deepEqual(selectUpdate([raw], build, "actual-branch"), {
    id,
    group: id,
    branch: "actual-branch",
    platform: "ios",
    runtimeVersion: build.runtime_version,
    message: `morph-build:${id}`,
  });

  for (const patch of [
    { branch: { name: "wrong" } },
    { runtime: { version: "v1" } },
    { runtimeVersion: "v1" },
    { message: "other-build" },
    { isRollBackToEmbedded: true },
  ]) {
    assert.throws(() => selectUpdate([{ ...raw, ...patch }], build, "actual-branch"));
  }
});

test("command runner enforces time and output limits", async () => {
  await assert.rejects(
    run(process.execPath, ["-e", "setTimeout(()=>{},10000)"], { cwd: tmpdir(), timeoutMs: 30 }),
    /command_timeout/,
  );

  await assert.rejects(
    run(process.execPath, ["-e", "process.stdout.write('x'.repeat(10000))"], {
      cwd: tmpdir(),
      maxBytes: 100,
    }),
    /command_output_limit/,
  );
});

test("EAS NoVcs resolves a materialized workspace without contaminating JSON stdout", async () => {
  const root = await mkdtemp(join(tmpdir(), "morph-no-vcs-test-"));

  const noVcs = fileURLToPath(
    new URL("../../shell/node_modules/eas-cli/build/vcs/clients/noVcs.js", import.meta.url),
  );

  try {
    const raw = await run(
      process.execPath,
      [
        "-e",
        "const Client = require(process.argv[1]).default; new Client().getRootPathAsync().then(root => console.log(JSON.stringify({root})));",
        noVcs,
      ],
      { cwd: root, env: easEnv(join(root, "apps/shell")) },
    );

    assert.deepEqual(JSON.parse(raw), { root });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("materialization reads only committed allowlisted files and refuses symlinks", async () => {
  const repo = await mkdtemp(join(tmpdir(), "morph-git-test-"));
  let root: string | undefined;

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();

  try {
    git("init");
    await mkdir(join(repo, "core/user-app/src"), { recursive: true });
    await writeFile(join(repo, "core/user-app/src/App.tsx"), "committed");
    await writeFile(join(repo, ".nvmrc"), "24.22.2\n");

    await writeFile(
      join(repo, "pnpm-workspace.yaml"),
      'packages:\n  - "apps/*"\n  - "packages/*"\n  - "core/*"\n',
    );

    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "seed");
    const commit = git("rev-parse", "HEAD");
    await writeFile(join(repo, "core/user-app/src/App.tsx"), "dirty");
    await writeFile(join(repo, ".env"), "SECRET=not-copied");
    root = await materializeShell(repo, commit);
    assert.equal(await readFile(join(root, "core/user-app/src/App.tsx"), "utf8"), "committed");
    await assert.rejects(readFile(join(root, ".env")));
    // A legacy snapshot has no manifest file for the runner to check.
    await assert.rejects(readFile(join(root, RUNTIME_MANIFEST_FILE)));
    const withManifest = await materializeShell(repo, commit, { schemaVersion: 1 } as never);

    try {
      assert.equal(
        await readFile(join(withManifest, RUNTIME_MANIFEST_FILE), "utf8"),
        '{"schemaVersion":1}',
      );
    } finally {
      await rm(withManifest, { recursive: true, force: true });
    }

    await mkdir(join(repo, "core/shell"), { recursive: true });
    await symlink("/tmp", join(repo, "core/shell/link"));
    git("add", "core/shell");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "unsafe");
    await assert.rejects(materializeShell(repo, git("rev-parse", "HEAD")), /unsupported_git_entry/);
    assert.equal(sha256("committed").length, 64);
  } finally {
    await rm(repo, { recursive: true, force: true });

    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  }
});
