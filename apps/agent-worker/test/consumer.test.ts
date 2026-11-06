import test from "node:test";
import assert from "node:assert/strict";
import { consumeAgentJob } from "../src/consumer.ts";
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
