import assert from "node:assert/strict";
import { test } from "node:test";
import { chmod, lstat, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Budget } from "../src/budget.ts";
import { PLAN_SCHEMA_VERSION, PlanUncertainError, PlanValidationError } from "../src/plan.ts";
import { PLAN_PROFILE, TEST_PROFILE } from "../src/profiles.ts";
import { TESTS_SCHEMA_VERSION, TestsValidationError, type TestRun } from "../src/tests.ts";
import { hash, inventory } from "../src/snapshot.ts";
import { generateSnapshot, type AgentTask, type StageState } from "../src/workflow.ts";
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
    criteria: [
      { id: "AC1", text: "private criterion text", testable: true },
      { id: "AC2", text: "Looks nice", testable: false },
    ],
    packages: [],
    uses: [],
    validation: { path: "static_and_runner" },
    uncertain: { flag: false, reasons: [] },
    ...change,
  });

const BODY = `import renderer from "react-test-renderer";
import App from "../src/App";
it("private test body", () => { expect(renderer.create(<App />).toJSON()).toBeTruthy(); });`;

const tests = (change: Record<string, unknown> = {}) =>
  JSON.stringify({
    schemaVersion: 1,
    testIds: ["counter"],
    tests: [{ path: "tests/AC1-counter.test.tsx", content: BODY }],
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
  const out = await mkdtemp(join(tmpdir(), "morph-stages-"));
  const records: Record<string, unknown>[] = [];
  const prompts: string[] = [];
  const codes: string[] = [];

  const promise = withTrace(
    {},
    () =>
      generateSnapshot({
        parent,
        contract: Buffer.from("x"),
        request: "secret request detail",
        outputRoot: out,
        sleep: async () => {},
        validate: async () => ({}),
        report: async (code) => void codes.push(code),
        edit: async (ws, _model, prompt) => {
          prompts.push(prompt);
          await ws.writeFile("user-app/src/App.tsx", GOOD);
        },
        ...task,
      }),
    (record) => records.push(record),
  );

  return {
    promise,
    records,
    prompts,
    codes,
    cleanup: async () => {
      await unlock(out);
      await rm(out, { recursive: true, force: true });
    },
  };
}

const events = (records: Record<string, unknown>[], name: string) =>
  records.filter((record) => record.event === name);

test("an invalid plan is asked for again once, with only the reason word, and spends no repair", async () => {
  const prompts: string[] = [];

  const r = await run({
    stages: { plan: true },
    plan: async (_ws, _model, prompt) => {
      prompts.push(prompt);

      return prompts.length === 1
        ? plan({ criteria: [{ id: "AC9", text: "leaky words" }] })
        : plan();
    },
  });

  try {
    const done = await r.promise;
    assert.equal(prompts.length, 2);

    assert.deepEqual(JSON.parse(prompts[1]!), {
      request: "secret request detail",
      retry: "schema",
    });

    assert.equal("retry" in JSON.parse(prompts[0]!), false);
    const retry = done.attempts.find((attempt) => attempt.outcome === "plan_invalid_retry");
    assert.deepEqual([retry?.stage, retry?.failure, retry?.attempt], ["plan", "plan", 0]);
    assert.equal(done.attempts.at(-1)!.attempt, 1);
    assert.equal(JSON.stringify(r.records).includes("leaky words"), false);
    assert.ok(r.codes.includes("plan_retry"));
  } finally {
    await r.cleanup();
  }
});

test("a plan that stays invalid ends the run after the single retry", async () => {
  let calls = 0;

  const r = await run({
    stages: { plan: true },
    plan: async () => {
      calls++;

      return "not json";
    },
  });

  try {
    await assert.rejects(r.promise, PlanValidationError);
    assert.equal(calls, 2);
    assert.equal(r.prompts.length, 0);
  } finally {
    await r.cleanup();
  }
});

test("an unsure plan is never retried", async () => {
  let calls = 0;

  const r = await run({
    stages: { plan: true },
    plan: async () => {
      calls++;

      return plan({ uncertain: { flag: true, reasons: ["ambiguous_target"] } });
    },
  });

  try {
    await assert.rejects(r.promise, PlanUncertainError);
    assert.equal(calls, 1);
  } finally {
    await r.cleanup();
  }
});

test("the test writer needs the plan stage and a session, and fails closed otherwise", async () => {
  const a = await run({ stages: { testWriter: true }, testWriter: async () => tests() });

  try {
    await assert.rejects(a.promise, /agent_test_writer_requires_plan/);
    assert.equal(a.prompts.length, 0);
  } finally {
    await a.cleanup();
  }

  const b = await run({ stages: { plan: true, testWriter: true }, plan: async () => plan() });

  try {
    await assert.rejects(b.promise, /agent_test_writer_unavailable/);
    assert.equal(b.prompts.length, 0);
  } finally {
    await b.cleanup();
  }
});

test("plan, tests, then coding; the writer sees no source and tests never enter the snapshot", async () => {
  const seen: { prompt: string; tools: number; readable: boolean }[] = [];
  const order: string[] = [];

  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => {
      order.push("plan");

      return plan();
    },
    testWriter: async (ws, _model, prompt, runInfo) => {
      order.push("tests");

      const readable = await ws.readFile("user-app/src/App.tsx").then(
        () => true,
        () => false,
      );

      seen.push({ prompt, tools: runInfo.profile.tools.length, readable });

      return tests();
    },
  });

  try {
    const done = await r.promise;
    assert.deepEqual(order, ["plan", "tests"]);
    assert.equal(seen[0]!.tools, 0);
    assert.equal(seen[0]!.readable, false);
    const sent = JSON.parse(seen[0]!.prompt);
    assert.deepEqual(sent.criteria, [{ id: "AC1", text: "private criterion text" }]);
    assert.equal(JSON.stringify(sent).includes("return null"), false);
    assert.equal(sent.existingApp, undefined);

    // The coder is told what it is judged on; the tests themselves stay out of its prompt and files.
    const coder = JSON.parse(r.prompts[0]!);
    assert.deepEqual(coder.acceptance.testIds, ["counter"]);
    assert.equal(r.prompts[0]!.includes("private test body"), false);

    assert.equal(
      (await readdir(done.root, { recursive: true })).some((name) => name.includes("tests")),
      false,
    );

    // No runner: nothing ran, so nothing passed and the bar is not met.
    assert.deepEqual(done.criteria, { AC1: "not_run", AC2: "not_run" });
    assert.equal(done.criteriaMet, false);

    const sealed = JSON.parse(await readFile(join(done.root, "validation.json"), "utf8"));
    assert.deepEqual(sealed.validation.criteria, { AC1: "not_run", AC2: "not_run" });

    assert.deepEqual(Object.keys(sealed.validation.tests).sort(), [
      "files",
      "hash",
      "schemaVersion",
      "testIds",
    ]);

    const logged = JSON.stringify(r.records);

    for (const secret of [
      "private test body",
      "private criterion text",
      "secret request detail",
      "counter",
    ]) {
      assert.equal(logged.includes(secret), false, secret);
    }

    assert.deepEqual(
      r.codes.filter((code) => code.startsWith("stage_")),
      ["stage_plan", "stage_tests", "stage_code", "stage_checks"],
    );
  } finally {
    await r.cleanup();
  }
});

test("with the stage flags off the coder prompt, events and record carry nothing extra", async () => {
  const r = await run({});

  try {
    const done = await r.promise;

    assert.deepEqual(Object.keys(JSON.parse(r.prompts[0]!)), [
      "request",
      "attempt",
      "validationFeedback",
    ]);

    assert.equal(
      r.codes.some((code) => code.startsWith("stage_") || code === "plan_retry"),
      false,
    );

    const sealed = JSON.parse(await readFile(join(done.root, "validation.json"), "utf8"));

    for (const key of ["plan", "tests", "criteria"]) {
      assert.equal(key in sealed.validation, false);
    }
  } finally {
    await r.cleanup();
  }
});

test("a failed criterion is repaired with a bounded message and then passes", async () => {
  let runs = 0;

  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    testWriter: async () => tests(),
    runTests: async (): Promise<TestRun> => {
      runs++;

      return runs === 1
        ? { report: { AC1: "failed", AC2: "not_run" }, messages: { AC1: "x".repeat(900) } }
        : { report: { AC1: "passed", AC2: "not_run" }, messages: {} };
    },
  });

  try {
    const done = await r.promise;
    assert.equal(runs, 2);
    assert.equal(r.prompts.length, 2);
    const feedback = JSON.parse(JSON.parse(r.prompts[1]!).validationFeedback);
    assert.equal(feedback[0].stage, "criteria");
    assert.equal(JSON.parse(feedback[0].detail)[0].message.length, 300);
    const failedAttempt = done.attempts.find((attempt) => attempt.outcome === "criteria_failed");

    assert.deepEqual(
      [failedAttempt?.stage, failedAttempt?.failure, failedAttempt?.signature],
      ["criteria", "compile", "AC1"],
    );

    assert.deepEqual(done.criteria, { AC1: "passed", AC2: "not_run" });
    assert.equal(done.criteriaMet, true);
    assert.equal(JSON.stringify(r.records).includes("xxxxxxxx"), false);
  } finally {
    await r.cleanup();
  }
});

test("a runner cannot invent criteria or statuses", async () => {
  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    testWriter: async () => tests(),
    runTests: async () =>
      ({
        report: { AC1: "passed", AC2: "maybe", AC99: "passed" },
        messages: {},
      }) as unknown as TestRun,
  });

  try {
    assert.deepEqual((await r.promise).criteria, { AC1: "passed", AC2: "not_run" });
  } finally {
    await r.cleanup();
  }
});

test("an invalid test set is asked for again once, then ends the run", async () => {
  let calls = 0;

  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    testWriter: async (_ws, _model, prompt) => {
      calls++;

      if (calls === 2) {
        assert.equal(JSON.parse(prompt).retry, "coverage");
      }

      return calls === 1
        ? tests({ tests: [{ path: "tests/AC2-x.test.tsx", content: BODY }] })
        : tests();
    },
  });

  try {
    await r.promise;
    assert.equal(calls, 2);
  } finally {
    await r.cleanup();
  }

  const bad = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    testWriter: async () => "nope",
  });

  try {
    await assert.rejects(bad.promise, TestsValidationError);
    assert.equal(bad.prompts.length, 0);
  } finally {
    await bad.cleanup();
  }
});

test("stage output is checkpointed and a matching resume skips both sessions", async () => {
  const states: StageState[] = [];

  const first = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    testWriter: async () => tests(),
    checkpoint: async (state) => void states.push(structuredClone(state)),
  });

  try {
    await first.promise;
  } finally {
    await first.cleanup();
  }

  assert.equal(states.length, 2);
  assert.equal(states[0]!.tests, undefined);
  assert.equal(states[1]!.tests?.tests[0]?.path, "tests/AC1-counter.test.tsx");

  let sessions = 0;

  const again = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => (sessions++, plan()),
    testWriter: async () => (sessions++, tests()),
    resume: states[1],
  });

  try {
    await again.promise;
    assert.equal(sessions, 0);
    assert.equal(events(again.records, "agent_stage_resumed").length, 2);
  } finally {
    await again.cleanup();
  }
});

test("a resume for another config, or with altered tests, is ignored", async () => {
  const states: StageState[] = [];

  const first = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    testWriter: async () => tests(),
    checkpoint: async (state) => void states.push(structuredClone(state)),
  });

  try {
    await first.promise;
  } finally {
    await first.cleanup();
  }

  const other = { ...states[1]!, configHash: "0".repeat(64) };
  const altered = structuredClone(states[1]!);
  // Still a valid test file, so only the stored hash can tell it was changed after freezing.
  altered.tests!.tests[0]!.content += "\n// edited";

  // Output made before a clarification arrived (or with another one) is not reused after it.
  const answered = { ...states[1]!, clarification: "f".repeat(64) };

  for (const [resume, planSessions, testSessions] of [
    [other, 1, 1],
    [altered, 0, 1],
    [answered, 1, 1],
  ] as const) {
    let p = 0;
    let t = 0;

    const r = await run({
      stages: { plan: true, testWriter: true },
      plan: async () => (p++, plan()),
      testWriter: async () => (t++, tests()),
      resume,
    });

    try {
      await r.promise;
      assert.deepEqual([p, t], [planSessions, testSessions]);
    } finally {
      await r.cleanup();
    }
  }
});

test("a lost lease stops the run before the next session", async () => {
  const controller = new AbortController();

  const r = await run({
    stages: { plan: true },
    signal: controller.signal,
    plan: async () => {
      controller.abort();

      return plan();
    },
  });

  try {
    await assert.rejects(r.promise, /agent_lease_lost/);
    assert.equal(r.prompts.length, 0);
  } finally {
    await r.cleanup();
  }
});

test("budget still gates the test writer", async () => {
  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    testWriter: async () => tests(),
    budget: new Budget(0),
  });

  try {
    await assert.rejects(r.promise, /agent_budget_exhausted/);
  } finally {
    await r.cleanup();
  }
});

test("the clarification reaches every stage and is recorded only as a hash", async () => {
  const seen: string[] = [];

  const r = await run({
    stages: { plan: true, testWriter: true },
    clarification: "private answer wording",
    plan: async (_ws, _model, prompt) => (seen.push(prompt), plan()),
    testWriter: async (_ws, _model, prompt) => (seen.push(prompt), tests()),
  });

  try {
    const done = await r.promise;

    for (const prompt of [...seen, r.prompts[0]!]) {
      assert.equal(JSON.parse(prompt).clarification, "private answer wording");
    }

    assert.match(done.clarificationSha256 ?? "", /^[a-f0-9]{64}$/);
    const sealed = JSON.parse(await readFile(join(done.root, "validation.json"), "utf8"));
    assert.deepEqual(Object.keys(sealed.validation.clarification), ["sha256"]);
    assert.equal(JSON.stringify(r.records).includes("private answer wording"), false);
    assert.equal(JSON.stringify(sealed).includes("private answer wording"), false);
  } finally {
    await r.cleanup();
  }
});

test("a lease lost during validation stops the run before anything is sealed", async () => {
  const controller = new AbortController();

  const r = await run({
    signal: controller.signal,
    validate: async () => {
      controller.abort();

      return {};
    },
  });

  try {
    await assert.rejects(r.promise, /agent_lease_lost/);
  } finally {
    await r.cleanup();
  }
});

test("the stage prompts ask for the schema versions the parsers accept", () => {
  assert.ok(PLAN_PROFILE.systemPrompt.includes(`{"schemaVersion":${PLAN_SCHEMA_VERSION},`));
  assert.ok(TEST_PROFILE.systemPrompt.includes(`{"schemaVersion":${TESTS_SCHEMA_VERSION},`));
  assert.ok(PLAN_PROFILE.systemPrompt.includes('"testable":true'));
});

const planWith = (change: Record<string, unknown>) => plan(change);

test("the coder is handed the plan's file layout and chosen libraries", async () => {
  const r = await run({
    stages: { plan: true },
    plan: async () =>
      planWith({
        files: [{ path: "user-app/src/App.tsx", action: "modify" }],
        uses: [{ name: "react", reason: "components" }],
      }),
    edit: async (ws, _model, prompt) => {
      r.prompts.push(prompt);
      await ws.writeFile("user-app/src/App.tsx", `import "react";\n${GOOD}`);
    },
  });

  try {
    await r.promise;

    assert.deepEqual(JSON.parse(r.prompts[0]!).plan, {
      files: [{ path: "user-app/src/App.tsx", action: "modify" }],
      uses: [{ name: "react", reason: "components" }],
    });
  } finally {
    await r.cleanup();
  }
});

test("a planned file that was not written is demanded once, before validation, and then accepted if still absent", async () => {
  let validations = 0;
  let sessions = 0;

  const r = await run({
    stages: { plan: true },
    plan: async () =>
      planWith({
        files: [
          { path: "user-app/src/App.tsx", action: "modify" },
          { path: "user-app/src/Extra.tsx", action: "create" },
        ],
      }),
    validate: async () => {
      validations++;

      return {};
    },
    edit: async (ws, _model, prompt) => {
      sessions++;
      r.prompts.push(prompt);
      await ws.writeFile("user-app/src/App.tsx", GOOD);
    },
  });

  try {
    const done = await r.promise;
    assert.equal(sessions, 2, "asked once, then the coder's choice stands");
    assert.equal(validations, 1, "the first attempt never reached the runner");
    assert.ok(done);

    assert.match(
      JSON.parse(r.prompts[1]!).validationFeedback,
      /plannedFilesNotCreated.*user-app\/src\/Extra\.tsx/,
    );

    assert.equal(events(r.records, "plan_deviation").length, 1);
    assert.equal(events(r.records, "plan_deviation_accepted").length, 1);
  } finally {
    await r.cleanup();
  }
});

test("following the demand lets the run through without a second ask", async () => {
  let sessions = 0;

  const r = await run({
    stages: { plan: true },
    plan: async () =>
      planWith({
        files: [
          { path: "user-app/src/App.tsx", action: "modify" },
          { path: "user-app/src/Extra.tsx", action: "create" },
        ],
      }),
    edit: async (ws) => {
      sessions++;
      await ws.writeFile("user-app/src/App.tsx", GOOD);

      if (sessions > 1) {
        await ws.writeFile("user-app/src/extra.tsx", GOOD); // case differs on purpose
      }
    },
  });

  try {
    await r.promise;
    assert.equal(sessions, 2);
    assert.equal(events(r.records, "plan_deviation_accepted").length, 0);
  } finally {
    await r.cleanup();
  }
});

test("a chosen library that no source imports is demanded", async () => {
  let sessions = 0;

  const r = await run({
    stages: { plan: true },
    plan: async () => planWith({ uses: [{ name: "react", reason: "components" }] }),
    edit: async (ws, _model, prompt) => {
      sessions++;
      r.prompts.push(prompt);
      await ws.writeFile("user-app/src/App.tsx", sessions > 1 ? `import "react";\n${GOOD}` : GOOD);
    },
  });

  try {
    await r.promise;
    assert.equal(sessions, 2);

    assert.match(
      JSON.parse(r.prompts[1]!).validationFeedback,
      /plannedLibrariesNotImported.*react/,
    );
  } finally {
    await r.cleanup();
  }
});

const REVISED_BODY = `import { mountApp } from "./morph-test-kit";
it("revised body", async () => { const r = await mountApp(); expect(r).toBeTruthy(); });`;

const FAILURE =
  'Error: expect(received).not.toBe(expected)  Expected: not "#fff"  Received: "#fff"     at Object.toBe (/w/tests/AC1-counter.test.tsx:9:3) at next (/w/src/App.tsx:4:1)';

/** An edit that writes different code every attempt, so a repeated failure is not the coder standing still. */
function changingEdit(prompts: string[] = []): NonNullable<AgentTask["edit"]> {
  return async (ws, _model, prompt) => {
    prompts.push(prompt);
    await ws.writeFile("user-app/src/App.tsx", `${GOOD}\n// attempt ${prompts.length}`);
  };
}

test("the same assertion failing again after the strongest model tried sends the test back once, and the new test reruns without a repair attempt", async () => {
  const sessions: string[] = [];
  const prompts: string[] = [];

  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    edit: changingEdit(prompts),
    testWriter: async (_ws, _model, prompt) => {
      sessions.push(prompt);

      return sessions.length === 1
        ? tests()
        : tests({ tests: [{ path: "tests/AC1-counter.test.tsx", content: REVISED_BODY }] });
    },
    runTests: async (frozen): Promise<TestRun> =>
      frozen.files[0]!.content === REVISED_BODY
        ? { report: { AC1: "passed", AC2: "not_run" }, messages: {} }
        : { report: { AC1: "failed", AC2: "not_run" }, messages: { AC1: FAILURE } },
  });

  try {
    const done = await r.promise;
    // Attempts 1 and 2 fail alike; attempt 3 is Opus, fails alike, and only then is the test questioned.
    assert.equal(prompts.length, 3);
    assert.equal(sessions.length, 2);
    const revise = JSON.parse(sessions[1]!).revise;
    assert.equal(revise[0].criterion, "AC1");

    assert.equal(
      revise[0].assertion,
      'Error: expect(received).not.toBe(expected) Expected: not "#fff"',
    );

    assert.equal(revise[0].files[0].path, "tests/AC1-counter.test.tsx");
    assert.equal(done.criteriaMet, true);
    assert.equal(done.attempts.filter((item) => item.outcome === "criteria_failed").length, 2);
    const revised = done.attempts.find((item) => item.outcome === "tests_revised");
    assert.deepEqual([revised?.attempt, revised?.stage, revised?.signature], [0, "tests", "AC1"]);
    assert.equal(JSON.stringify(r.records).includes("not.toBe"), false);
  } finally {
    await r.cleanup();
  }
});

test("a coder that left the code alone is not evidence against the test", async () => {
  let sessions = 0;

  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    testWriter: async () => (sessions++, tests()),
    runTests: async (): Promise<TestRun> => ({
      report: { AC1: "failed", AC2: "not_run" },
      messages: { AC1: FAILURE },
    }),
  });

  try {
    await assert.rejects(r.promise, /agent_repair_exhausted/);
    assert.equal(sessions, 1);
  } finally {
    await r.cleanup();
  }
});

test("a revision that changes nothing, is rejected, or asserts less leaves the tests alone and is tried once", async () => {
  const weaker = tests({
    tests: [
      {
        path: "tests/AC1-counter.test.tsx",
        content: `it("w", () => { expect(1).toBe(1); });`,
      },
    ],
  });

  const strong = tests({
    tests: [
      {
        path: "tests/AC1-counter.test.tsx",
        content: `it("s", () => { expect(1).toBe(1); expect(2).toBe(2); });`,
      },
    ],
  });

  for (const [first, answer] of [
    [tests(), () => tests()],
    [tests(), () => "nope"],
    [strong, () => weaker],
  ] as const) {
    let sessions = 0;
    let runs = 0;

    const r = await run({
      stages: { plan: true, testWriter: true },
      plan: async () => plan(),
      edit: changingEdit(),
      testWriter: async () => (++sessions === 1 ? first : answer()),
      runTests: async (): Promise<TestRun> => {
        runs++;

        return { report: { AC1: "failed", AC2: "not_run" }, messages: { AC1: "same failure" } };
      },
    });

    try {
      await assert.rejects(r.promise, /agent_repair_exhausted/);
      assert.equal(sessions, 2);
      assert.equal(runs, 3);
    } finally {
      await r.cleanup();
    }
  }
});

test("a fatal error during the revision ends the run with that error, not with exhaustion", async () => {
  let sessions = 0;

  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    edit: changingEdit(),
    testWriter: async () => {
      if (++sessions === 1) {
        return tests();
      }

      throw new Error("quota_exceeded");
    },
    runTests: async (): Promise<TestRun> => ({
      report: { AC1: "failed", AC2: "not_run" },
      messages: { AC1: FAILURE },
    }),
  });

  try {
    await assert.rejects(r.promise, /quota_exceeded/);
  } finally {
    await r.cleanup();
  }
});

test("different failures between attempts are not a suspect test", async () => {
  let sessions = 0;
  let runs = 0;

  const r = await run({
    stages: { plan: true, testWriter: true },
    plan: async () => plan(),
    edit: changingEdit(),
    testWriter: async () => (sessions++, tests()),
    runTests: async (): Promise<TestRun> => {
      runs++;

      return runs < 3
        ? { report: { AC1: "failed", AC2: "not_run" }, messages: { AC1: `failure ${runs}` } }
        : { report: { AC1: "passed", AC2: "not_run" }, messages: {} };
    },
  });

  try {
    await r.promise;
    assert.equal(sessions, 1);
  } finally {
    await r.cleanup();
  }
});
