import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkLogSink, trace, traceSpan, withTrace, safeErrorChain } from "../src/trace.ts";
import { run } from "../src/common.ts";

const requestId = "11111111-1111-4111-8111-111111111111";

test("request traces persist across writers and redact arbitrary data and nested provider errors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "morph-trace-test-"));

  try {
    await withTrace(
      { requestId },
      async () => {
        trace("tool_result", {
          tool: "read_file",
          path: "user-app/src/App.tsx",
          outputBytes: 123,
          prompt: "SECRET_PROMPT",
          content: "SECRET_SOURCE",
          Authorization: "SECRET_TOKEN",
          code: "sb_secret_KEY",
        });

        await assert.rejects(
          traceSpan("sdk_session", { model: "sonnet" }, async () => {
            throw new Error("agent_pipeline_failed", {
              cause: new Error("SECRET_PROVIDER", {
                cause: new Error("command_failed:docker:1"),
              }),
            });
          }),
        );
      },
      createWorkLogSink(directory),
    );

    withTrace(
      { requestId },
      () => trace("request_progress", { code: "request_failed" }),
      createWorkLogSink(directory),
    );

    const path = join(directory, `${requestId}.jsonl`);
    const text = await readFile(path, "utf8");
    assert.doesNotMatch(text, /SECRET_|sb_secret|Authorization|prompt|content/);

    const records = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    assert.equal(records.length, 4);
    assert.ok(records.every((record) => record.requestId === requestId && record.time));

    assert.deepEqual(records.find((record) => record.event === "stage_failed").errors, [
      "agent_pipeline_failed",
      "unclassified_error",
      "command_failed:docker:1",
    ]);

    assert.equal(records.at(-1).code, "request_failed");
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("command failure records exit, duration and compiler codes without raw arguments or stderr", async () => {
  const records: Record<string, unknown>[] = [];

  await withTrace(
    { requestId },
    async () => {
      await assert.rejects(
        run(process.execPath, ["-e", "console.error('TS2307 SECRET_STDERR');process.exit(3)"], {
          cwd: tmpdir(),
        }),
        /command_failed/,
      );
    },
    (record) => records.push(record),
  );

  const result = records.find((record) => record.event === "command_result")!;
  assert.equal(result.exitCode, 3);
  assert.deepEqual(result.diagnostics, ["TS2307"]);
  assert.ok(Number(result.stderrBytes) > 0);

  assert.ok(
    records.some(
      (record) => record.event === "stage_failed" && typeof record.durationMs === "number",
    ),
  );

  assert.doesNotMatch(JSON.stringify(records), /SECRET_STDERR|console.error|process.exit/);
});

test("unsafe log targets fail closed; error cause cycles are bounded", async () => {
  const directory = await mkdtemp(join(tmpdir(), "morph-trace-test-"));

  try {
    await symlink(join(directory, "target"), join(directory, `${requestId}.jsonl`));

    assert.throws(
      () => withTrace({ requestId }, () => trace("request_progress"), createWorkLogSink(directory)),
      /work_log_write_failed/,
    );

    const error = new Error("SECRET");
    error.cause = error;
    assert.deepEqual(safeErrorChain(error), ["unclassified_error"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("run config fields keep only hashes, plain names and numbers", () => {
  const records: Record<string, unknown>[] = [];
  const good = "a".repeat(64);

  withTrace(
    {},
    () => {
      trace("agent_run_config", {
        configHash: good,
        promptHash: good,
        promptVersion: "code-abcdef123456",
        profile: "code",
        totalMs: 900000,
      });

      trace("agent_run_config", {
        configHash: "a".repeat(63),
        promptHash: "G".repeat(64),
        promptVersion: "sk-secret",
        profile: "has space",
        totalMs: "900000",
      });
    },
    (record) => records.push(record),
  );

  assert.equal(records[0]!.configHash, good);
  assert.equal(records[0]!.promptVersion, "code-abcdef123456");
  assert.equal(records[0]!.totalMs, 900000);

  for (const key of ["configHash", "promptHash", "promptVersion", "profile", "totalMs"]) {
    assert.equal(key in records[1]!, false, key);
  }
});

test("test and criteria events keep only counts, hashes and fixed words, never test text", () => {
  const records: Record<string, unknown>[] = [];
  const hash = "a".repeat(64);

  withTrace(
    {},
    () => {
      trace("agent_tests_completed", {
        outcome: "valid",
        files: 2,
        tests: 3,
        sha256: hash,
        failure: "tests",
        reason: "coverage",
      });

      trace("agent_criteria_result", { passed: 1, failed: 1, notRun: 2, criteria: 4 });

      trace("agent_tests_invalid", {
        tests: "three",
        sha256: "not a hash",
        testContent: "it('secret test body', () => {})",
        testIds: ["secret-id"],
        message: "expected 'secret request detail' to be shown",
        criteriaReport: { AC1: "passed" },
      });
    },
    (record) => records.push(record),
  );

  assert.equal(records[0]!.tests, 3);
  assert.equal(records[0]!.sha256, hash);
  assert.equal(records[0]!.reason, "coverage");
  assert.deepEqual([records[1]!.passed, records[1]!.failed, records[1]!.notRun], [1, 1, 2]);

  for (const key of ["tests", "sha256", "testContent", "testIds", "message", "criteriaReport"]) {
    assert.equal(key in records[2]!, false, key);
  }
});

test("plan events keep only counts and fixed words, never plan text or paths", () => {
  const records: Record<string, unknown>[] = [];

  withTrace(
    {},
    () => {
      trace("agent_plan_invalid", {
        outcome: "invalid",
        reason: "schema",
        failure: "plan",
        criteria: 3,
        files: 2,
      });

      trace("agent_plan_completed", {
        reason: "Add a login button to the settings screen",
        criteria: "three",
        planText: "AC1 add a button",
        criteriaText: [{ id: "AC1", text: "secret request detail" }],
        packages: ["left-pad"],
        paths: ["user-app/src/Secret.tsx"],
        uncertainReasons: ["the request is unclear"],
      });
    },
    (record) => records.push(record),
  );

  assert.equal(records[0]!.reason, "schema");
  assert.equal(records[0]!.criteria, 3);
  assert.equal(records[0]!.files, 2);
  assert.equal(records[0]!.failure, "plan");

  for (const key of [
    "reason",
    "criteria",
    "planText",
    "criteriaText",
    "packages",
    "paths",
    "uncertainReasons",
  ]) {
    assert.equal(key in records[1]!, false, key);
  }

  assert.deepEqual(safeErrorChain(new Error("agent_plan_invalid")), ["agent_plan_invalid"]);
  assert.deepEqual(safeErrorChain(new Error("agent_plan_uncertain")), ["agent_plan_uncertain"]);
  assert.deepEqual(safeErrorChain(new Error("Add a login button")), ["unclassified_error"]);
});

test("the run summary keeps cost, time and versions, and drops request text and keys", () => {
  const records: Record<string, unknown>[] = [];

  withTrace(
    {},
    () => {
      trace("agent_run_summary", {
        configHash: "b".repeat(64),
        promptVersion: "code-4be0ae8af329",
        attempt: 2,
        sessions: 2,
        costUsd: 0.2,
        inputTokens: 200,
        outputTokens: 40,
        sessionMs: 1000,
        durationMs: 3000,
        request: "make my bank app",
        apiKey: "sk-ant-secret",
      });

      trace("compiler_diagnostics", {
        stage: "lint_failed",
        diagnostics: ["@typescript-eslint/no-deprecated", "TS2322", "src/App.tsx:1:1 secret text"],
        outcome: "failed",
      });
    },
    (record) => records.push(record),
  );

  assert.equal(records[0]!.configHash, "b".repeat(64));
  assert.equal(records[0]!.promptVersion, "code-4be0ae8af329");

  assert.deepEqual(
    [records[0]!.sessions, records[0]!.costUsd, records[0]!.sessionMs],
    [2, 0.2, 1000],
  );

  assert.equal("request" in records[0]!, false);
  assert.equal("apiKey" in records[0]!, false);
  assert.deepEqual(records[1]!.diagnostics, ["@typescript-eslint/no-deprecated", "TS2322"]);
});
