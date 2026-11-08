import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Tables } from "@morph/db";
import { assert, result, startHeartbeat, type Client } from "../../build-worker/src/common.ts";
import { loadSnapshot, storeChild } from "../../build-worker/src/snapshots.ts";
import { validateInRunner, SnapshotValidationError } from "../../build-worker/src/materialize.ts";
import {
  generateSnapshot,
  recordedValidation,
  RepairableValidationError,
  type AgentTask,
} from "./workflow.ts";
import { hash, inventory, readSnapshot } from "./snapshot.ts";
import { trace, traceSpan, safeErrorChain, withTrace } from "../../build-worker/src/trace.ts";

export interface ConsumerOptions {
  repo: string;
  outputRoot: string;
  edit: AgentTask["edit"];
  plan?: AgentTask["plan"];
  /** Stage flags, read once per job and pinned into the run config. */
  stages?: AgentTask["stages"];
  head(platform: string, runtime: string): Promise<{ group: string; branch: string }>;
  publicEnv: Record<string, string>;
}

export async function consumeAgentJob(client: Client, workerId: string, options: ConsumerOptions) {
  const job = result(await client.rpc("claim_agent_job", { p_worker_id: workerId }))?.[0];

  if (!job) {
    return null;
  }

  return processAgentJob(client, job, workerId, options);
}

export async function processAgentJob(
  client: Client,
  job: Tables<"jobs">,
  workerId: string,
  options: ConsumerOptions,
) {
  return withTrace(
    { requestId: (job.payload as { requestId: string }).requestId, jobId: job.id, workerId },
    () => traceSpan("agent_job", {}, () => processAgentJobInner(client, job, workerId, options)),
  );
}

async function processAgentJobInner(
  client: Client,
  job: Tables<"jobs">,
  workerId: string,
  options: ConsumerOptions,
) {
  // A lost completion response must leave the claim blocked, never rewrite success to failure.
  let completionStarted = false;
  const requestId = (job.payload as { requestId: string }).requestId;

  const report = async (code: string) => {
    trace("request_progress", { code });
    result(await client.rpc("append_request_event", { p_request_id: requestId, p_code: code }));
    console.log(JSON.stringify({ event: "request_progress", requestId, code }));
  };

  const stopHeartbeat = startHeartbeat(client, job.id, workerId);

  try {
    const request = result(
      await client
        .from("agent_requests")
        .select("*")
        .eq("id", requestId)
        .eq("user_id", job.user_id)
        .eq("status", "running")
        .single(),
    );

    assert(request, "agent_request_missing");

    const build = result(
      await client
        .from("builds")
        .select("*")
        .eq("id", request.base_build_id)
        .eq("user_id", job.user_id)
        .eq("status", "succeeded")
        .eq("publication_state", "published")
        .single(),
    );

    assert(
      build &&
        build.snapshot_id === request.base_snapshot_id &&
        build.eas_update_group_id === request.expected_group_id &&
        !build.test_render_failure,
      "agent_base_mismatch",
    );

    const head = await options.head(build.platform, build.runtime_version);
    assert(head.group === request.expected_group_id, "eas_head_changed");

    const stored = await traceSpan(
      "load_base_snapshot",
      { snapshotId: request.base_snapshot_id },
      () => loadSnapshot(client, request.base_snapshot_id, job.user_id),
    );

    const parent = { ...stored.manifest, files: stored.files, lock: stored.lock };

    const generated = await generateSnapshot({
      parent,
      report,
      request: request.request_text,
      outputRoot: options.outputRoot,
      contract: await readFile(join(options.repo, "packages/shell-api/src/index.d.ts")),
      edit: options.edit,
      plan: options.plan,
      stages: options.stages,
      validate: async (files) => {
        const sourceFiles = inventory(files);
        const sourceManifestHash = hash(JSON.stringify(sourceFiles));

        try {
          return await traceSpan("runner_validation", { files: files.length }, () =>
            validateInRunner(
              options.repo,
              { ...build, id: job.id, test_render_failure: false, public_env: options.publicEnv },
              {
                ...stored,
                row: { ...stored.row, source_manifest_hash: sourceManifestHash },
                manifest: { ...stored.manifest, sourceFiles, sourceManifestHash },
                files: files.map((file) => ({ ...file, sha256: hash(file.bytes) })),
              },
            ),
          );
        } catch (error) {
          if (error instanceof SnapshotValidationError) {
            throw new RepairableValidationError(error.diagnostics);
          }

          throw error;
        }
      },
    });

    assert(
      (await options.head(build.platform, build.runtime_version)).group ===
        request.expected_group_id,
      "eas_head_changed",
    );

    const verified = await readSnapshot(generated.root, generated.manifestHash);

    const child = await traceSpan(
      "store_child_snapshot",
      { snapshotId: verified.manifest.snapshotId },
      () =>
        storeChild(client, {
          ...verified,
          validation: recordedValidation(
            generated.validation,
            generated.attempts,
            generated.runConfig,
            generated.plan,
          ),
        }),
    );

    await report("snapshot_stored");
    completionStarted = true;

    // finish_agent_job is idempotent for the same snapshot, so a lost response can be retried.
    await traceSpan("finish_agent_job", { snapshotId: child.row.id }, async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          result(
            await client.rpc("finish_agent_job", {
              p_job_id: job.id,
              p_worker_id: workerId,
              p_snapshot_id: child.row.id,
            }),
          );

          return;
        } catch (error) {
          if (attempt >= 3) {
            throw error;
          }

          await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
        }
      }
    });

    return {
      jobId: job.id,
      requestId,
      snapshotId: child.row.id,
      parentSnapshotId: request.base_snapshot_id,
      manifestHash: child.row.snapshot_manifest_hash,
      localManifestHash: generated.manifestHash,
      attempts: generated.attempts,
      runConfig: generated.runConfig,
      validation: generated.validation,
    };
  } catch (error) {
    trace("agent_job_failed", { errors: safeErrorChain(error) });

    if (!completionStarted) {
      result(
        await client.rpc("finish_agent_job", {
          p_job_id: job.id,
          p_worker_id: workerId,
          p_error_code: "agent_pipeline_failed",
        }),
      );
    }

    // Do not persist provider errors or source-origin diagnostics in API-visible rows/logs.
    throw new Error(completionStarted ? "agent_completion_uncertain" : "agent_pipeline_failed", {
      cause: error,
    });
  } finally {
    stopHeartbeat();
  }
}
