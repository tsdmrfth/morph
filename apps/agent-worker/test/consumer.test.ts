import test from "node:test";
import assert from "node:assert/strict";
import { CriteriaUnmetError, consumeAgentJob, failureCodeFor, park } from "../src/consumer.ts";
import { PlanDependencyError, PlanUncertainError, PlanValidationError } from "../src/plan.ts";
import { TestsValidationError } from "../src/tests.ts";
import { startHeartbeat, type Client } from "../../build-worker/src/common.ts";
import { MemoryService } from "./memory-service.ts";

test("changed EAS head fails the claimed request before provider/runner/storage; error is sanitized", async () => {
  const service = new MemoryService();

  service.rows.set("builds", [
    {
      id: "base-build",
      user_id: "owner",
      status: "succeeded",
      publication_state: "published",
      snapshot_id: "base",
      eas_update_group_id: "old",
      test_render_failure: false,
    },
  ]);

  service.rows.set("agent_requests", [
    {
      id: "request",
      user_id: "owner",
      status: "queued",
      base_build_id: "base-build",
      base_snapshot_id: "base",
      expected_group_id: "old",
    },
  ]);

  let edits = 0;

  await assert.rejects(
    consumeAgentJob(service.client, "worker", {
      repo: "/unused",
      outputRoot: "/unused",
      publicEnv: {},
      head: async () => ({ group: "new", branch: "production" }),
      edit: async () => {
        edits++;
      },
    }),
    /^Error: agent_pipeline_failed$/,
  );

  assert.equal(edits, 0);
  assert.equal(service.uploads, 0);
  assert.equal(service.rows.get("agent_requests")![0]!.status, "failed");
  assert.equal(service.rows.get("agent_requests")![0]!.error_code, "agent_pipeline_failed");
});

test("stage failures end the request with a fixed code the user can see; anything else stays generic", () => {
  assert.equal(failureCodeFor(new PlanUncertainError(["missing_detail"])), "agent_plan_uncertain");
  assert.equal(failureCodeFor(new PlanDependencyError()), "agent_plan_needs_dependency");
  assert.equal(failureCodeFor(new PlanValidationError("schema")), "agent_plan_invalid");
  assert.equal(failureCodeFor(new TestsValidationError("coverage")), "agent_tests_invalid");
  assert.equal(failureCodeFor(new CriteriaUnmetError()), "agent_criteria_unmet");

  assert.equal(
    failureCodeFor(new Error("rate limit: provider secret text")),
    "agent_pipeline_failed",
  );

  assert.equal(failureCodeFor(new Error("agent_budget_exhausted")), "agent_pipeline_failed");
});

test("the heartbeat reports a lost lease and ignores other errors", async () => {
  for (const [message, lost] of [
    ["job_not_running", true],
    ["network down", false],
  ] as const) {
    let calls = 0;
    let reported = 0;

    const client = {
      rpc: async () => {
        calls++;

        return { data: null, error: { message } };
      },
    } as unknown as Client;

    const stop = startHeartbeat(client, "job", "worker", 5, () => reported++);
    await new Promise((resolve) => setTimeout(resolve, 40));
    stop();
    assert.ok(calls > 0);
    assert.equal(reported > 0, lost, message);
  }
});

test("parking retries transient failures and gives up only when the database refuses the question", async () => {
  const outcomes = (messages: (string | null)[]) => {
    let calls = 0;

    const client = {
      rpc: async () => {
        const message = messages[Math.min(calls++, messages.length - 1)];

        return message ? { data: null, error: { message } } : { data: null, error: null };
      },
    } as unknown as Client;

    return { client, calls: () => calls };
  };

  const flaky = outcomes(["network down", null]);
  assert.equal(await park(flaky.client, "job", "worker", ["missing_detail"]), true);
  assert.equal(flaky.calls(), 2);

  for (const refusal of ["clarification_already_asked", "clarification_not_requested"]) {
    const refused = outcomes([refusal]);
    assert.equal(await park(refused.client, "job", "worker", ["missing_detail"]), false);
    assert.equal(refused.calls(), 1);
  }

  const broken = outcomes(["permission denied"]);

  await assert.rejects(
    park(broken.client, "job", "worker", ["missing_detail"]),
    /^Error: supabase_operation_failed:unknown$/,
  );

  assert.equal(broken.calls(), 3);
});
