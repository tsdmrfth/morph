import test from "node:test";
import assert from "node:assert/strict";
import { chmod, lstat, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { consumeAgentJob, CLARIFICATION_TTL_SECONDS } from "../src/consumer.ts";
import { MemoryService } from "./memory-service.ts";
import { fixture } from "./storage-fixture.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const JOB = "88888888-8888-4888-8888-888888888888";
const REQUEST = "77777777-7777-4777-8777-777777777777";

async function unlock(path: string) {
  await chmod(path, 0o700).catch(() => {});

  if ((await lstat(path).catch(() => undefined))?.isDirectory()) {
    for (const entry of await readdir(path)) {
      await unlock(join(path, entry));
    }
  }
}

/** A service where the pause, answer and resume RPCs behave the way the migration says they do. */
class Flow extends MemoryService {
  attempt = 1;

  parks: Record<string, unknown>[] = [];

  finished: Record<string, unknown>[] = [];

  events: string[] = [];

  eventFences: unknown[] = [];

  baseRpc = this.rpc;

  rpc = async (name: string, args: Record<string, unknown>) => {
    const request = this.rows.get("agent_requests")![0]!;

    if (name === "claim_agent_job") {
      if (request.status !== "queued") {
        return { data: [], error: null };
      }

      request.status = "running";

      return {
        data: [
          {
            id: JOB,
            user_id: request.user_id,
            type: "agent",
            status: "running",
            attempt: this.attempt,
            payload: { requestId: REQUEST },
          },
        ],
        error: null,
      };
    }

    if (name === "append_request_event") {
      this.events.push(String(args.p_code));
      this.eventFences.push([args.p_job_id, args.p_worker_id]);

      return { data: null, error: null };
    }

    if (name === "save_agent_stage") {
      this.rows.set("agent_request_stages", [
        {
          request_id: REQUEST,
          run_stages: args.p_run_stages,
          config_hash: args.p_config_hash,
          stage_state: args.p_state,
        },
      ]);

      return { data: null, error: null };
    }

    if (name === "park_agent_request") {
      this.parks.push(args);
      request.status = "awaiting_user";

      return { data: null, error: null };
    }

    if (name === "finish_agent_job") {
      this.finished.push(args);
      request.status = "failed";

      return { data: null, error: null };
    }

    return this.baseRpc(name, args);
  };
}

function seed(clarify: boolean) {
  const f = fixture();
  const service = new Flow();
  service.objects = f.service.objects;
  service.rows = f.service.rows;
  service.owner = f.service.owner;

  service.rows.set("builds", [
    {
      id: "base-build",
      user_id: service.owner,
      status: "succeeded",
      publication_state: "published",
      snapshot_id: f.manifest.snapshotId,
      eas_update_group_id: "group",
      test_render_failure: false,
      platform: "ios",
      runtime_version: "v2",
    },
  ]);

  service.rows.set("agent_requests", [
    {
      id: REQUEST,
      user_id: service.owner,
      status: "queued",
      base_build_id: "base-build",
      base_snapshot_id: f.manifest.snapshotId,
      expected_group_id: "group",
      request_text: "make it nicer",
      publish_requested: false,
      clarify_requested: clarify,
    },
  ]);

  return service;
}

const plan = (change: Record<string, unknown> = {}) =>
  JSON.stringify({
    schemaVersion: 3,
    files: [{ path: "user-app/src/App.tsx", action: "modify" }],
    criteria: [{ id: "AC1", text: "Looks nicer", testable: false }],
    packages: [],
    uses: [],
    validation: { path: "static_and_runner" },
    uncertain: { flag: false, reasons: [] },
    ...change,
  });

test("an unsure plan pauses the request, the answer wakes it, and the pinned flags and answer reach the stages", async () => {
  const service = seed(true);
  const out = await mkdtemp(join(tmpdir(), "morph-flow-"));
  let planned = 0;
  let edits = 0;
  let editPrompt = "";
  let planPrompt = "";

  const options = (stages: Record<string, boolean>, answer: boolean) => ({
    repo,
    outputRoot: out,
    publicEnv: {},
    head: async () => ({ group: "group", branch: "production" }),
    stages,
    plan: async (_ws: unknown, _model: string, prompt: string) => {
      planned++;
      planPrompt = prompt;

      return answer ? plan() : plan({ uncertain: { flag: true, reasons: ["missing_detail"] } });
    },
    edit: async (_ws: unknown, _model: string, prompt: string) => {
      edits++;
      editPrompt = prompt;
      throw new Error("stop here");
    },
  });

  try {
    // First claim: the plan is unsure and the client asked to be asked, so the request parks.
    const first = await consumeAgentJob(
      service.client,
      "worker",
      options({ plan: true }, false) as never,
    );

    assert.deepEqual(first && "awaitingUser" in first && first.awaitingUser, true);
    assert.equal(edits, 0);
    assert.equal(service.finished.length, 0);
    assert.equal(service.rows.get("agent_requests")![0]!.status, "awaiting_user");
    assert.deepEqual(service.parks[0]!.p_reasons, ["missing_detail"]);
    assert.equal(service.parks[0]!.p_ttl_seconds, CLARIFICATION_TTL_SECONDS);

    // The user answers: the database puts the request back to queued and the next claim is attempt 2.
    service.rows.set("request_clarifications", [
      { request_id: REQUEST, answer: "the blue home button" },
    ]);

    service.rows.get("agent_requests")![0]!.status = "queued";
    service.attempt = 2;

    // The worker's own settings now have the stage off; the pinned run_stages must win.
    await assert.rejects(
      consumeAgentJob(service.client, "worker", options({}, true) as never),
      /agent_pipeline_failed/,
    );

    assert.equal(planned, 2);
    assert.ok(planPrompt.includes("the blue home button"));
    assert.equal(edits, 1);
    assert.ok(editPrompt.includes("the blue home button"));
    assert.equal(service.finished.length, 1);

    // Every progress event carries the job and worker id, so a taken-over worker is refused by the database.
    assert.ok(service.eventFences.length > 0);

    assert.ok(
      service.eventFences.every(
        (f) => (f as unknown[])[0] === JOB && (f as unknown[])[1] === "worker",
      ),
    );
  } finally {
    await unlock(out);
    await rm(out, { recursive: true, force: true });
  }
});

test("without the clarify opt-in an unsure plan fails the request instead of pausing it", async () => {
  const service = seed(false);
  const out = await mkdtemp(join(tmpdir(), "morph-flow-"));

  try {
    await assert.rejects(
      consumeAgentJob(service.client, "worker", {
        repo,
        outputRoot: out,
        publicEnv: {},
        head: async () => ({ group: "group", branch: "production" }),
        stages: { plan: true },
        plan: async () => plan({ uncertain: { flag: true, reasons: ["missing_detail"] } }),
        edit: async () => {},
      } as never),
      /agent_plan_uncertain/,
    );

    assert.equal(service.parks.length, 0);
    assert.equal(service.finished[0]!.p_error_code, "agent_plan_uncertain");
  } finally {
    await unlock(out);
    await rm(out, { recursive: true, force: true });
  }
});

test("flags are pinned at the first claim: a flag turned on later does not reach a request that started without it", async () => {
  const service = seed(false);
  const out = await mkdtemp(join(tmpdir(), "morph-flow-"));
  let planned = 0;
  let edits = 0;

  const options = (stages: Record<string, boolean>) => ({
    repo,
    outputRoot: out,
    publicEnv: {},
    head: async () => ({ group: "group", branch: "production" }),
    stages,
    plan: async () => {
      planned++;

      return plan();
    },
    edit: async () => {
      edits++;
      throw new Error("stop here");
    },
  });

  try {
    // First claim with everything off: nothing is saved, and the run goes straight to coding.
    await assert.rejects(consumeAgentJob(service.client, "worker", options({}) as never));
    assert.equal(service.rows.get("agent_request_stages"), undefined);

    // The request is claimed again (lost lease) after an operator switched the plan stage and the pack on.
    service.rows.get("agent_requests")![0]!.status = "queued";
    service.attempt = 2;

    await assert.rejects(
      consumeAgentJob(
        service.client,
        "worker",
        options({ plan: true, capabilityPack: true }) as never,
      ),
    );

    assert.equal(planned, 0, "the plan stage stayed off");
    assert.equal(edits, 2, "coding ran both times without the stages");
  } finally {
    await unlock(out);
    await rm(out, { recursive: true, force: true });
  }
});
