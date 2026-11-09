import assert from "node:assert/strict";
import { test } from "node:test";
import { chmod, lstat, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Budget, MIN_SESSION_MS, TOTAL_BUDGET_MS, TRANSIENT_WAITS_MS } from "../src/budget.ts";
import { AgentEditError } from "../src/failures.ts";
import { FEEDBACK_LIMIT, FeedbackLog } from "../src/feedback.ts";
import { compileSignature, escalate } from "../src/routing.ts";
import {
  generateSnapshot,
  recordedValidation,
  RepairableValidationError,
  type Attempt,
} from "../src/workflow.ts";
import { hash, inventory } from "../src/snapshot.ts";
import { CODE_PROFILE } from "../src/profiles.ts";
import { createRunConfig } from "../src/runconfig.ts";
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
const BAD = 'import "node:fs";';
const transient = () => new AgentEditError("rate_limit", "agent_rate_limit_failed:x");

/** Sealed snapshots are read-only; make the tree writable so it can be removed. */
async function unlock(path: string) {
  await chmod(path, 0o700).catch(() => {});

  if ((await lstat(path).catch(() => undefined))?.isDirectory()) {
    for (const entry of await readdir(path)) {
      await unlock(join(path, entry));
    }
  }
}

async function run(
  edit: (model: string, call: number) => Promise<string | void>,
  options: {
    validate?: () => Promise<Record<string, unknown>>;
    budget?: Budget;
  } = {},
) {
  const out = await mkdtemp(join(tmpdir(), "morph-output-"));
  const models: string[] = [];
  const sleeps: number[] = [];
  const timeouts: number[] = [];
  const profiles: string[] = [];
  const prompts: string[] = [];
  const records: Record<string, unknown>[] = [];
  let calls = 0;

  const promise = withTrace(
    {},
    () =>
      generateSnapshot({
        parent,
        contract: Buffer.from("x"),
        request: "x",
        outputRoot: out,
        budget: options.budget,
        sleep: async (ms) => void sleeps.push(ms),
        validate: options.validate ?? (async () => ({})),
        edit: async (ws, model, prompt, _report, runOptions) => {
          models.push(model);
          prompts.push(prompt);
          timeouts.push(runOptions!.timeoutMs);
          profiles.push(runOptions!.profile.name);
          const content = await edit(model, ++calls);

          if (content) {
            await ws.writeFile("user-app/src/App.tsx", content);
          }
        },
      }),
    (record) => records.push(record),
  );

  return {
    promise,
    models,
    sleeps,
    timeouts,
    profiles,
    prompts,
    records,
    cleanup: async () => {
      await unlock(out);
      await rm(out, { recursive: true, force: true });
    },
  };
}

test("transient failures wait, retry the same stage and do not spend a repair attempt", async () => {
  const r = await run(async (_model, call) => {
    if (call <= 2) {
      throw transient();
    }

    return GOOD;
  });

  try {
    const child = await r.promise;
    assert.deepEqual(r.sleeps, [...TRANSIENT_WAITS_MS]);
    assert.deepEqual(r.models, ["sonnet", "sonnet", "sonnet"]);
    assert.equal(JSON.parse(r.prompts[2]!).attempt, 1);

    assert.deepEqual(
      child.attempts.map(({ outcome, failure }) => ({ outcome, failure })),
      [
        { outcome: "edit_transient_retry", failure: "transient" },
        { outcome: "edit_transient_retry", failure: "transient" },
        { outcome: "passed", failure: undefined },
      ],
    );
  } finally {
    await r.cleanup();
  }
});

test("a transient retry still leaves all repair attempts available", async () => {
  const r = await run(async (_model, call) => {
    if (call === 1) {
      throw transient();
    }

    return BAD;
  });

  try {
    await assert.rejects(r.promise, /agent_repair_exhausted/);
    assert.equal(r.models.length, 4); // 1 transient + 3 repair attempts
  } finally {
    await r.cleanup();
  }
});

test("transient retries are capped at two per run, then the original error surfaces", async () => {
  const failure = transient();

  const r = await run(async () => {
    throw failure;
  });

  try {
    await assert.rejects(r.promise, (error) => error === failure);
    assert.equal(r.models.length, 3);
    assert.equal(r.sleeps.length, 2);
  } finally {
    await r.cleanup();
  }
});

test("fatal edit failures end the run immediately without waiting", async () => {
  for (const kind of ["authentication", "execution"] as const) {
    const failure = new AgentEditError(kind, `agent_${kind}_failed`);

    const r = await run(async () => {
      throw failure;
    });

    try {
      await assert.rejects(r.promise, (error) => error === failure);
      assert.deepEqual(r.sleeps, []);
      assert.equal(r.models.length, 1);
    } finally {
      await r.cleanup();
    }
  }
});

test("an exhausted budget ends the run with a controlled error before another session starts", async () => {
  let clock = 0;
  const budget = new Budget(10 * 60_000, () => clock);

  const r = await run(
    async () => {
      clock += 10 * 60_000 - MIN_SESSION_MS + 1; // the session itself ate the budget

      return BAD;
    },
    { budget },
  );

  try {
    await assert.rejects(r.promise, /^Error: agent_budget_exhausted$/);
    assert.equal(r.models.length, 1);
    assert.ok(r.records.some((record) => record.event === "agent_budget_exhausted"));
  } finally {
    await r.cleanup();
  }
});

test("a transient failure whose wait does not fit the budget ends with budget exhaustion", async () => {
  let clock = 0;
  const budget = new Budget(60_000, () => clock);
  const failure = transient();

  const r = await run(
    async () => {
      clock += 5_000; // 55 s left: less than the 30 s wait plus a 30 s session
      throw failure;
    },
    { budget },
  );

  try {
    await assert.rejects(r.promise, (error) => {
      assert.equal((error as Error).message, "agent_budget_exhausted");
      assert.equal((error as Error).cause, failure);

      return true;
    });

    assert.deepEqual(r.sleeps, []);
  } finally {
    await r.cleanup();
  }
});

test("each session gets min(180 s, remaining budget) as its timeout", async () => {
  let clock = 0;
  const budget = new Budget(300_000, () => clock);

  const r = await run(
    async (_model, call) => {
      clock += 150_000;

      return call === 1 ? BAD : GOOD;
    },
    { budget },
  );

  try {
    await r.promise;
    assert.deepEqual(r.timeouts, [180_000, 150_000]);
    assert.deepEqual(r.profiles, ["code", "code"]);
  } finally {
    await r.cleanup();
  }
});

test("the same failure twice escalates to Opus; the final attempt is Opus regardless", async () => {
  const same = await run(async (_m, call) => (call <= 2 ? BAD : GOOD));

  try {
    await same.promise;
    assert.deepEqual(same.models, ["sonnet", "sonnet", "opus"]);
  } finally {
    await same.cleanup();
  }

  let validations = 0;

  const different = await run(async (_m, call) => (call === 1 ? BAD : GOOD), {
    validate: async () => {
      if (++validations === 1) {
        throw new RepairableValidationError("typecheck failed");
      }

      return {};
    },
  });

  try {
    await different.promise;
    assert.deepEqual(different.models, ["sonnet", "sonnet", "opus"]); // final attempt is always Opus
  } finally {
    await different.cleanup();
  }
});

test("feedback accumulates across attempts instead of being overwritten", async () => {
  let validations = 0;

  const r = await run(async (_m, call) => (call === 1 ? BAD : GOOD), {
    validate: async () => {
      if (++validations === 1) {
        throw new RepairableValidationError("TS2322 mismatch");
      }

      return {};
    },
  });

  try {
    await r.promise;
    assert.equal(JSON.parse(r.prompts[0]!).validationFeedback, "[]");
    const third = JSON.parse(JSON.parse(r.prompts[2]!).validationFeedback);

    assert.deepEqual(
      third.map((entry: { stage: string }) => entry.stage),
      ["static", "runner"],
    );
  } finally {
    await r.cleanup();
  }
});

test("escalate ignores transient history and stays on Opus once used", () => {
  const attempt = (fields: Partial<Attempt>): Attempt => ({
    attempt: 1,
    model: "sonnet",
    outcome: "x",
    stage: "static",
    ...fields,
  });

  assert.equal(escalate([]), "sonnet");
  assert.equal(escalate([attempt({ failure: "transient", stage: "edit" })]), "sonnet");

  assert.equal(
    escalate([
      attempt({ failure: "transient", stage: "edit" }),
      attempt({ failure: "transient", stage: "edit" }),
    ]),
    "sonnet",
  );

  assert.equal(
    escalate([
      attempt({ failure: "policy", signature: "a" }),
      attempt({ failure: "compile", stage: "runner", signature: "a" }),
    ]),
    "sonnet",
  );

  assert.equal(escalate([attempt({ failure: "policy", signature: "a" })], true), "opus");

  assert.equal(
    compileSignature("a.tsx(3,7): error TS2322: x\nb.tsx(9,1): error TS2345: y"),
    "TS2322,TS2345",
  );

  assert.equal(compileSignature("src/Foo.tsx(8,2): error TS2345: z\nTS2322"), "TS2322,TS2345");

  assert.equal(
    escalate([
      attempt({ failure: "policy", signature: "a" }),
      attempt({ failure: "policy", signature: "a" }),
    ]),
    "opus",
  );

  assert.equal(escalate([attempt({ model: "opus", failure: "policy", signature: "b" })]), "opus");
});

test("feedback is deduplicated, newest-first on overflow and always within the limit", () => {
  const log = new FeedbackLog();
  log.add("static", 1, "same");
  log.add("runner", 2, "other");
  log.add("static", 3, "same");

  assert.deepEqual(JSON.parse(log.render()), [
    { stage: "runner", attempts: [2], detail: "other" },
    { stage: "static", attempts: [1, 3], detail: "same" },
  ]);

  const big = new FeedbackLog();
  big.add("static", 1, "a".repeat(5000));
  big.add("runner", 2, "b".repeat(5000));
  const rendered = big.render();
  assert.ok(rendered.length <= FEEDBACK_LIMIT);

  assert.deepEqual(
    JSON.parse(rendered).map((entry: { stage: string }) => entry.stage),
    ["runner"],
  );

  const single = new FeedbackLog();
  single.add("runner", 1, '"'.repeat(20_000)); // JSON escaping doubles the size
  const trimmed = single.render();
  assert.ok(trimmed.length <= FEEDBACK_LIMIT);
  assert.equal(JSON.parse(trimmed)[0].stage, "runner");
  assert.ok(JSON.parse(trimmed)[0].detail.length > 3000); // trimmed to fit, not emptied
  assert.equal(new FeedbackLog().render(), "[]");
});

test("timeouts are transient: retried on the same attempt and model", async () => {
  const r = await run(async (_m, call) => {
    if (call === 1) {
      throw new AgentEditError("timeout", "agent_timeout_failed");
    }

    return GOOD;
  });

  try {
    const child = await r.promise;
    assert.deepEqual(r.sleeps, [TRANSIENT_WAITS_MS[0]]);
    assert.equal(child.attempts[0]!.failure, "transient");
    assert.ok(r.records.some((x) => x.event === "agent_edit_failed" && x.failure === "transient"));
  } finally {
    await r.cleanup();
  }
});

test("the run config is sealed with the snapshot and stays the same across repair attempts", async () => {
  const r = await run(async (_m, call) => (call === 1 ? BAD : GOOD));

  try {
    const child = await r.promise;
    assert.equal(child.attempts.length, 2);

    const sealed = JSON.parse(await readFile(join(child.root, "validation.json"), "utf8"));
    assert.deepEqual(sealed.validation.runConfig, child.runConfig);
    assert.deepEqual(sealed.validation.attempts, child.attempts);
    assert.equal(child.runConfig.profile, "code");
    assert.equal(child.runConfig.promptHash, hash(CODE_PROFILE.systemPrompt));
    assert.equal(child.runConfig.budget.totalMs, TOTAL_BUDGET_MS);

    const configs = r.records.filter((x) => x.event === "agent_run_config");
    assert.equal(configs.length, 1);
    assert.equal(configs[0]!.configHash, child.runConfig.configHash);

    const hashes = r.records
      .filter((x) => x.event === "agent_attempt_started" || x.event === "agent_attempt_completed")
      .map((x) => x.configHash);

    assert.equal(hashes.length, 3);
    assert.deepEqual(new Set(hashes), new Set([child.runConfig.configHash]));
  } finally {
    await r.cleanup();
  }
});

test("run config trace carries only hashes, names and numbers", async () => {
  const r = await run(async () => GOOD);

  try {
    const child = await r.promise;
    const record = r.records.find((x) => x.event === "agent_run_config")!;

    assert.deepEqual(
      Object.keys(record)
        .filter((key) => !["time", "runId", "pid", "sequence", "event"].includes(key))
        .sort(),
      ["configHash", "profile", "promptHash", "promptVersion", "totalMs"],
    );

    assert.equal(record.promptVersion, child.runConfig.promptVersion);
    assert.equal(record.totalMs, TOTAL_BUDGET_MS);
  } finally {
    await r.cleanup();
  }
});

test("the recorded validation carries attempts and run config, and the validator cannot override them", async () => {
  const r = await run(async () => GOOD, {
    validate: async () => ({ passed: true, runConfig: "forged", attempts: [] }),
  });

  try {
    const child = await r.promise;

    const recorded = recordedValidation(child.validation, child.attempts, child.runConfig, {
      run: child.run,
    });

    assert.equal(recorded.passed, true);
    assert.deepEqual(recorded.runConfig, child.runConfig);
    assert.deepEqual(recorded.attempts, child.attempts);

    const sealed = JSON.parse(await readFile(join(child.root, "validation.json"), "utf8"));
    assert.deepEqual(sealed.validation, JSON.parse(JSON.stringify(recorded)));
  } finally {
    await r.cleanup();
  }
});

test("with no plan stage the recorded validation has exactly the pre-plan shape", () => {
  const runConfig = createRunConfig({ profile: CODE_PROFILE, totalMs: 1, maxRepairAttempts: 3 });
  const recorded = recordedValidation({ passed: true }, [], runConfig);
  assert.deepEqual(Object.keys(recorded), ["passed", "attempts", "runConfig"]);
});

test("a validator cannot claim a plan ran", () => {
  const runConfig = createRunConfig({ profile: CODE_PROFILE, totalMs: 1, maxRepairAttempts: 3 });
  assert.equal("plan" in recordedValidation({ plan: "forged" }, [], runConfig), false);
});
