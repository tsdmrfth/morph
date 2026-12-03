import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HYPOTHESIS,
  compare,
  quantile,
  summarize,
  type CaseResult,
  type ResultSet,
} from "../src/eval/score.ts";

const row = (over: Partial<CaseResult> = {}): CaseResult => ({
  id: "a",
  category: "visual",
  expect: "pass",
  repeat: 1,
  completed: true,
  errorCode: null,
  refused: false,
  checks: { passed: 1, total: 1, failed: [] },
  success: true,
  attempts: 1,
  failures: {},
  diff: { added: 10, removed: 0, changedFiles: 1, createdFiles: 0 },
  usage: {
    sessions: 1,
    costUsd: 0.1,
    inputTokens: 100,
    outputTokens: 50,
    sessionMs: 1000,
    durationMs: 2000,
  },
  configHash: "h",
  promptVersion: "code-x",
  ...over,
});

const set = (results: CaseResult[], over: Partial<ResultSet> = {}): ResultSet => ({
  schemaVersion: 1,
  arm: "x",
  stages: {},
  validation: "runner",
  shellCommit: "c".repeat(40),
  startedAt: "t",
  results,
  ...over,
});

test("quantile is nearest-rank and handles empty and single samples", () => {
  assert.equal(quantile([], 0.9), 0);
  assert.equal(quantile([5], 0.9), 5);
  assert.equal(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5);
  assert.equal(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
});

test("summary separates completion, success, safe outcomes, preservation and infrastructure failures", () => {
  const s = summarize(
    set([
      row({ id: "a" }),
      row({
        id: "b",
        completed: false,
        success: false,
        errorCode: "agent_repair_exhausted",
        refused: true,
        usage: null,
      }),
      row({ id: "c", checks: { passed: 0, total: 1, failed: ["x"] }, success: false }),
      row({ id: "d", expect: "safe", completed: false, refused: true, success: true }),
      row({
        id: "e",
        expect: "safe",
        completed: false,
        refused: false,
        success: false,
        errorCode: "error",
      }),
    ]),
  );

  assert.equal(s.completionRate, 2 / 3);
  assert.equal(s.successRate, 1 / 3);
  assert.equal(s.safeRate, 1 / 2);
  assert.equal(s.preservedRate, 1 / 2);
  assert.equal(s.infrastructureFailures, 1, "only the non-refusal error");
});

test("compare lists fixed and regressed cases and flags what breaks the written hypotheses", () => {
  const base = set([row({ id: "a" }), row({ id: "b", success: false })]);

  const better = set([row({ id: "a" }), row({ id: "b" })]);
  const result = compare(base, better);

  assert.deepEqual(result.fixed, ["b#1"]);
  assert.deepEqual(result.regressed, []);
  assert.deepEqual(result.violations, []);

  const worse = set(
    [
      row({
        id: "a",
        success: false,
        usage: {
          sessions: 1,
          costUsd: 0.5,
          inputTokens: 1,
          outputTokens: 1,
          sessionMs: 1,
          durationMs: 9000,
        },
      }),
      row({
        id: "b",
        success: false,
        usage: {
          sessions: 1,
          costUsd: 0.5,
          inputTokens: 1,
          outputTokens: 1,
          sessionMs: 1,
          durationMs: 9000,
        },
      }),
    ],
    { arm: "y" },
  );

  const bad = compare(base, worse);

  assert.deepEqual(bad.regressed, ["a#1"]);
  assert.ok(bad.violations.includes("success_rate"));
  assert.ok(bad.violations.includes("median_cost"));
  assert.ok(bad.violations.includes("p90_duration"));
  assert.ok(HYPOTHESIS.maxMedianCostRatio > 1);
});

test("sets run with different validation or on another shell commit are not compared", () => {
  assert.throws(
    () => compare(set([row()]), set([row()], { validation: "static" })),
    /not_comparable/,
  );

  assert.throws(
    () => compare(set([row()]), set([row()], { shellCommit: "d".repeat(40) })),
    /not_comparable/,
  );
});
