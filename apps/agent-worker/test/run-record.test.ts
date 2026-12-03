import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateSnapshot, runRecord, RunMetrics } from "../src/workflow.ts";
import { createRunConfig } from "../src/runconfig.ts";
import { CODE_PROFILE } from "../src/profiles.ts";
import { hash, inventory, readSnapshot } from "../src/snapshot.ts";

const files = [
  { path: "package.json", bytes: Buffer.from("{}") },
  { path: "src/App.tsx", bytes: Buffer.from("export default function App() { return null; }") },
];

const parent = {
  snapshotId: "16c06b91-b746-42b2-9643-860699429b83",
  userId: "00000000-0000-4000-8000-000000000001",
  baseShellCommit: "1".repeat(40),
  runtimeVersion: "test",
  dependencyLockHash: hash("lock"),
  sourceManifestHash: hash(JSON.stringify(inventory(files))),
  files,
  lock: Buffer.from("lock"),
};

test("a run records versions, check outcomes, time and cost, and nothing the user wrote", async () => {
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));
  const secret = "MY-SECRET-REQUEST-TEXT sk-ant-should-never-appear";
  let calls = 0;

  try {
    const child = await generateSnapshot({
      parent,
      contract: Buffer.from("contract"),
      request: secret,
      outputRoot: out,
      edit: async (workspace, _model, _prompt, _report, session) => {
        calls++;

        session?.usage?.({
          costUsd: 0.1,
          inputTokens: 100,
          outputTokens: 20,
          durationMs: 500,
          turns: 2,
        });

        // The first attempt breaks the source policy, the second is fine.
        await workspace.writeFile(
          "user-app/src/App.tsx",
          calls === 1 ? 'import "node:fs";' : "export default function App() { return 1; }",
        );
      },
      validate: async () => ({ exported: true }),
    });

    const { run } = child;
    assert.equal(run.configHash, child.runConfig.configHash);
    assert.equal(run.promptVersion, child.runConfig.promptVersion);
    assert.equal(run.planId, null);
    assert.deepEqual(run.checks, { attempts: 2, failures: { static: 1 } });
    assert.equal(run.usage.sessions, 2);
    assert.equal(run.usage.inputTokens, 200);
    assert.equal(run.usage.outputTokens, 40);
    assert.ok(Math.abs(run.usage.costUsd - 0.2) < 1e-9);
    assert.ok(run.usage.durationMs >= 0);

    // The same record is sealed with the snapshot, and no copy of the request or a key is in it.
    const stored = await readSnapshot(child.root, child.manifestHash);
    assert.ok(stored.manifest.snapshotId);
    const sealed = JSON.stringify(run);
    assert.doesNotMatch(sealed, /SECRET|sk-ant/);

    for (const path of [child.root, join(child.root, "source"), join(child.root, "source/src")]) {
      await chmod(path, 0o700);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("the plan id is a hash of the plan, stable for the same plan and different for another", () => {
  const runConfig = createRunConfig({ profile: CODE_PROFILE, totalMs: 1, maxRepairAttempts: 3 });
  const metrics = new RunMetrics().summary();

  const planA = {
    schemaVersion: 2,
    files: [{ path: "user-app/src/App.tsx", action: "modify" }],
  } as never;

  const planB = {
    schemaVersion: 2,
    files: [{ path: "user-app/src/Other.tsx", action: "create" }],
  } as never;

  const make = (plan: never) =>
    runRecord({
      runConfig,
      plan,
      attempts: [],
      metrics,
      runtimeManifestHash: null,
      packShown: false,
    });

  assert.match(make(planA).planId!, /^[a-f0-9]{64}$/);
  assert.equal(make(planA).planId, make(planA).planId);
  assert.notEqual(make(planA).planId, make(planB).planId);
});
