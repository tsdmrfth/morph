import assert from "node:assert/strict";
import { test } from "node:test";
import { chmod, lstat, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Budget } from "../src/budget.ts";
import { AgentEditError } from "../src/failures.ts";
import { PlanDependencyError, PlanUncertainError, PlanValidationError } from "../src/plan.ts";
import { PLAN_PROFILE, planProfile, TEST_PROFILE } from "../src/profiles.ts";
import { hash, inventory } from "../src/snapshot.ts";
import { generateSnapshot, type AgentTask } from "../src/workflow.ts";
import { withTrace } from "../../build-worker/src/trace.ts";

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

const GOOD = "export default function App() { return 1; }";

const plan = (change: Record<string, unknown> = {}) =>
  JSON.stringify({
    schemaVersion: 3,
    files: [{ path: "user-app/src/App.tsx", action: "modify" }],
    criteria: [{ id: "AC1", text: "Shows one", testable: true }],
    packages: [],
    uses: [],
    validation: { path: "static_and_runner" },
    uncertain: { flag: false, reasons: [] },
    ...change,
  });

async function unlock(path: string) {
  await chmod(path, 0o700).catch(() => {});

  if ((await lstat(path).catch(() => undefined))?.isDirectory()) {
    for (const entry of await readdir(path)) {
      await unlock(join(path, entry));
    }
  }
}

async function run(task: Partial<AgentTask>) {
  const out = await mkdtemp(join(tmpdir(), "morph-plan-"));
  const order: string[] = [];
  const records: Record<string, unknown>[] = [];
  const sleeps: number[] = [];

  const promise = withTrace(
    {},
    () =>
      generateSnapshot({
        parent,
        contract: Buffer.from("x"),
        request: "secret request detail",
        outputRoot: out,
        sleep: async (ms) => void sleeps.push(ms),
        validate: async () => ({}),
        edit: async (ws) => {
          order.push("edit");
          await ws.writeFile("user-app/src/App.tsx", GOOD);
        },
        ...task,
      }),
    (record) => records.push(record),
  );

  return {
    promise,
    order,
    records,
    sleeps,
    cleanup: async () => {
      await unlock(out);
      await rm(out, { recursive: true, force: true });
    },
  };
}

const events = (records: Record<string, unknown>[], name: string) =>
  records.filter((record) => record.event === name);

test("with the flag off the plan session never runs, even if one is supplied", async () => {
  let planned = 0;

  const r = await run({
    plan: async () => {
      planned++;

      return plan();
    },
  });

  try {
    const done = await r.promise;
    assert.equal(planned, 0);
    assert.equal("plan" in done.runConfig, false);
    assert.equal(done.plan, undefined);
    assert.equal(events(r.records, "agent_plan_started").length, 0);

    const sealed = JSON.parse(await readFile(join(done.root, "validation.json"), "utf8"));
    assert.equal("plan" in sealed.validation, false);
  } finally {
    await r.cleanup();
  }
});

test("with the flag on a valid plan runs first, then coding, and is recorded as counts", async () => {
  const seen: { prompt: string; profile: string; timeoutMs: number }[] = [];

  const r = await run({
    stages: { plan: true },
    plan: async (_ws, model, prompt, options) => {
      assert.equal(model, "sonnet");
      seen.push({ prompt, profile: options.profile.name, timeoutMs: options.timeoutMs });

      return plan();
    },
  });

  try {
    const done = await r.promise;
    assert.equal(done.runConfig.stages.plan, true);
    assert.equal(done.runConfig.plan?.profile, "plan");
    assert.deepEqual(done.plan?.files.length, 1);
    assert.equal(seen[0]!.profile, "plan");
    assert.equal(seen[0]!.timeoutMs, PLAN_PROFILE.timeoutMs);
    assert.deepEqual(JSON.parse(seen[0]!.prompt), { request: "secret request detail" });
    assert.deepEqual(r.order, ["edit"]);

    const sealed = JSON.parse(await readFile(join(done.root, "validation.json"), "utf8"));

    assert.deepEqual(sealed.validation.plan, {
      schemaVersion: 3,
      files: 1,
      criteria: 1,
      testable: 1,
      uses: 0,
    });

    const completed = events(r.records, "agent_plan_completed")[0]!;
    assert.equal(completed.outcome, "valid");
    assert.equal(completed.criteria, 1);
    assert.equal(completed.configHash, done.runConfig.configHash);
  } finally {
    await r.cleanup();
  }
});

test("an invalid plan stops the run before coding with a plan failure and no leaked text", async () => {
  const r = await run({ stages: { plan: true }, plan: async () => "I will add a button" });

  try {
    await assert.rejects(r.promise, (error: Error) => {
      assert.ok(error instanceof PlanValidationError);
      assert.equal(error.message, "agent_plan_invalid");

      return true;
    });

    assert.deepEqual(r.order, []);
    const invalid = events(r.records, "agent_plan_invalid")[0]!;
    assert.equal(invalid.reason, "not_json");
    assert.equal(invalid.failure, "plan");
    assert.equal(JSON.stringify(r.records).includes("secret request detail"), false);
    assert.equal(JSON.stringify(r.records).includes("I will add a button"), false);
  } finally {
    await r.cleanup();
  }
});

test("an uncertain plan stops with agent_plan_uncertain and its fixed reasons", async () => {
  const r = await run({
    stages: { plan: true },
    plan: async () => plan({ uncertain: { flag: true, reasons: ["missing_detail"] } }),
  });

  try {
    await assert.rejects(r.promise, (error: Error) => {
      assert.ok(error instanceof PlanUncertainError);
      assert.equal(error.message, "agent_plan_uncertain");
      assert.deepEqual(error.reasons, ["missing_detail"]);

      return true;
    });

    assert.deepEqual(r.order, []);
    assert.equal(events(r.records, "agent_plan_completed")[0]!.outcome, "uncertain");
  } finally {
    await r.cleanup();
  }
});

test("a plan that needs a package fails with agent_plan_needs_dependency", async () => {
  const r = await run({
    stages: { plan: true },
    plan: async () => plan({ packages: [{ name: "left-pad", reason: "pad" }] }),
  });

  try {
    await assert.rejects(r.promise, (error: Error) => {
      assert.ok(error instanceof PlanDependencyError);
      assert.equal(error.message, "agent_plan_needs_dependency");

      return true;
    });

    assert.deepEqual(r.order, []);
    assert.equal(events(r.records, "agent_plan_completed")[0]!.outcome, "dependency");
    assert.equal(JSON.stringify(r.records).includes("left-pad"), false);
  } finally {
    await r.cleanup();
  }
});

test("a plan that lists only packages the runtime already allows is not a dependency block", async () => {
  const r = await run({
    stages: { plan: true },
    plan: async () => plan({ packages: [{ name: "react-native", reason: "already allowed" }] }),
  });

  try {
    await r.promise;
    assert.equal(events(r.records, "agent_plan_completed")[0]!.outcome, "valid");
  } finally {
    await r.cleanup();
  }
});

const manifestWith = (allowedImports: string[]) => ({
  schemaVersion: 1 as const,
  baseShellCommit: "a".repeat(40),
  runtimeVersion: "v2",
  dependencyLockHash: "b".repeat(64),
  platforms: ["ios" as const],
  dependencies: { react: "19.3.0", "react-native": "0.88.1" },
  nativeModules: [],
  permissions: { ios: [], android: [] },
  allowedImports,
  typeOnlyImports: [],
});

test("the planner is told the allowed imports and to put the ones it chooses in uses", () => {
  const prompt = planProfile().systemPrompt;

  assert.match(prompt, /Imports: .*react-native/);
  assert.match(prompt, /must NOT be listed in packages/);
  assert.match(prompt, /uses: 0-10 allowed imports/);
});

test("the planner hears about navigation and storage only when this runtime allows them", () => {
  const full = planProfile(
    manifestWith([
      "react",
      "react-native",
      "react/jsx-runtime",
      "@react-navigation/native",
      "expo-secure-store",
    ]),
  ).systemPrompt;

  assert.match(
    full,
    /navigation \(@react-navigation\/\*\) and persistent storage \(expo-secure-store/,
  );

  // A legacy parent has neither, so suggesting them would only get the plan rejected.
  const legacy = planProfile().systemPrompt;

  assert.ok(!legacy.includes("@react-navigation"));
  assert.ok(!legacy.includes("expo-secure-store"));
});

test("the test writer is told what its files may not mention and how to wait for async work", () => {
  for (const word of ["setImmediate", "process", "global", "require", "fetch"]) {
    assert.ok(TEST_PROFILE.systemPrompt.includes(word), word);
  }

  assert.match(
    TEST_PROFILE.systemPrompt,
    /await act\(async \(\) => \{ await Promise\.resolve\(\); \}\)/,
  );
});

test("the flag on without a plan session fails closed before anything starts", async () => {
  const r = await run({ stages: { plan: true } });

  try {
    await assert.rejects(r.promise, /agent_plan_unavailable/);
    assert.deepEqual(r.order, []);
  } finally {
    await r.cleanup();
  }
});

test("a transient plan error waits and retries within the run's transient budget", async () => {
  let calls = 0;

  const r = await run({
    stages: { plan: true },
    plan: async () => {
      if (++calls === 1) {
        throw new AgentEditError("rate_limit", "agent_rate_limit_failed:x");
      }

      return plan();
    },
  });

  try {
    await r.promise;
    assert.equal(calls, 2);
    assert.deepEqual(r.sleeps, [30_000]);
  } finally {
    await r.cleanup();
  }
});

test("plan and coding retries share one transient budget, and the plan retry is recorded", async () => {
  let planCalls = 0;
  let editCalls = 0;

  const r = await run({
    stages: { plan: true },
    plan: async () => {
      if (++planCalls === 1) {
        throw new AgentEditError("rate_limit", "agent_rate_limit_failed:x");
      }

      return plan();
    },
    edit: async () => {
      editCalls++;
      throw new AgentEditError("rate_limit", "agent_rate_limit_failed:x");
    },
  });

  try {
    await assert.rejects(r.promise, /agent_rate_limit_failed/);
    assert.deepEqual(r.sleeps, [30_000, 90_000]);
    assert.equal(planCalls, 2);
    assert.equal(editCalls, 2);
  } finally {
    await r.cleanup();
  }
});

test("a plan retry that does not fit the budget ends the run", async () => {
  let now = 0;
  const budget = new Budget(60_000, () => now);

  const r = await run({
    stages: { plan: true },
    budget,
    plan: async () => {
      now = 1;
      throw new AgentEditError("rate_limit", "agent_rate_limit_failed:x");
    },
  });

  try {
    await assert.rejects(r.promise, /agent_budget_exhausted/);
    assert.deepEqual(r.sleeps, []);
  } finally {
    await r.cleanup();
  }
});

test("an uncertain plan leaves only its fixed reason words in the trace, never criteria text", async () => {
  const r = await run({
    stages: { plan: true },
    plan: async () =>
      plan({
        criteria: [{ id: "AC1", text: "private criterion wording", testable: true }],
        uncertain: { flag: true, reasons: ["missing_detail"] },
      }),
  });

  try {
    await assert.rejects(r.promise, PlanUncertainError);
    const logged = JSON.stringify(r.records);
    assert.equal(logged.includes("private criterion wording"), false);
    assert.equal(logged.includes("secret request detail"), false);
  } finally {
    await r.cleanup();
  }
});

test("neither criteria text nor free-text uncertainty reasons reach the trace", async () => {
  const r = await run({
    stages: { plan: true },
    plan: async () =>
      plan({
        criteria: [{ id: "AC1", text: "private criterion wording", testable: true }],
        uncertain: { flag: true, reasons: ["private uncertainty wording"] },
      }),
  });

  try {
    await assert.rejects(r.promise, PlanValidationError);
    const logged = JSON.stringify(r.records);
    assert.equal(logged.includes("private criterion wording"), false);
    assert.equal(logged.includes("private uncertainty wording"), false);
  } finally {
    await r.cleanup();
  }

  const bad = await run({
    stages: { plan: true },
    plan: async () =>
      plan({ criteria: [{ id: "AC9", text: "private bad wording", testable: true }] }),
  });

  try {
    await assert.rejects(bad.promise, PlanValidationError);
    assert.equal(JSON.stringify(bad.records).includes("private bad wording"), false);
  } finally {
    await bad.cleanup();
  }
});

test("a fatal plan session error is not retried", async () => {
  let calls = 0;

  const r = await run({
    stages: { plan: true },
    plan: async () => {
      calls++;
      throw new AgentEditError("authentication", "agent_authentication_failed:x");
    },
  });

  try {
    await assert.rejects(r.promise, /agent_authentication_failed/);
    assert.equal(calls, 1);
    assert.deepEqual(r.order, []);
  } finally {
    await r.cleanup();
  }
});

test("no time left means the plan session does not start", async () => {
  let calls = 0;
  const spent = new Budget(10, () => 0);

  const r = await run({
    stages: { plan: true },
    budget: spent,
    plan: async () => {
      calls++;

      return plan();
    },
  });

  try {
    await assert.rejects(r.promise, /agent_budget_exhausted/);
    assert.equal(calls, 0);
  } finally {
    await r.cleanup();
  }
});
