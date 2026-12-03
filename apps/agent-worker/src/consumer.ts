import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Tables } from "@morph/db";
import {
  assert,
  json,
  result,
  startHeartbeat,
  type Client,
} from "../../build-worker/src/common.ts";
import {
  gitBlob,
  loadSnapshot,
  manifestOfCommit,
  storeChild,
} from "../../build-worker/src/snapshots.ts";
import {
  testInRunner,
  validateInRunner,
  SnapshotValidationError,
} from "../../build-worker/src/materialize.ts";
import { buildCapabilityPack, type Source } from "@morph/validation";
import {
  generateSnapshot,
  recordedValidation,
  RepairableValidationError,
  type AgentTask,
  type StageState,
} from "./workflow.ts";
import { PlanDependencyError, PlanUncertainError, PlanValidationError } from "./plan.ts";
import { TestsValidationError, criteriaFromFiles } from "./tests.ts";
import type { Json } from "@morph/db";
import { hash, inventory, readSnapshot } from "./snapshot.ts";
import { trace, traceSpan, safeErrorChain, withTrace } from "../../build-worker/src/trace.ts";

export interface ConsumerOptions {
  repo: string;
  outputRoot: string;
  edit: AgentTask["edit"];
  plan?: AgentTask["plan"];
  testWriter?: AgentTask["testWriter"];
  runTests?: AgentTask["runTests"];
  /** Run frozen tests in the isolated build runner. An injected `runTests` wins over this. */
  runnerTests?: boolean;
  /** How long a paused request waits for its answer. A paused request holds the single pipeline channel. */
  clarificationTtlSeconds?: number;
  /** Stage flags, read once per job and pinned into the run config. */
  stages?: AgentTask["stages"];
  head(platform: string, runtime: string): Promise<{ group: string; branch: string }>;
  publicEnv: Record<string, string>;
}

/** How long a question waits for its answer. Short on purpose: the channel stays blocked meanwhile. */
export const CLARIFICATION_TTL_SECONDS = 2 * 60 * 60;

/** The publish bar was not met: a criterion that has to pass did not. */
export class CriteriaUnmetError extends Error {
  constructor() {
    super("agent_criteria_unmet");
    this.name = "CriteriaUnmetError";
  }
}

/**
 * The fixed code a stage failure ends the request with, so the user sees why. Everything else stays the
 * generic code: provider errors and source-origin diagnostics never reach API-visible rows.
 */
export function failureCodeFor(error: unknown): string {
  if (error instanceof PlanUncertainError) {
    return "agent_plan_uncertain";
  }

  if (error instanceof PlanDependencyError) {
    return "agent_plan_needs_dependency";
  }

  if (error instanceof PlanValidationError) {
    return "agent_plan_invalid";
  }

  if (error instanceof TestsValidationError) {
    return "agent_tests_invalid";
  }

  if (error instanceof CriteriaUnmetError) {
    return "agent_criteria_unmet";
  }

  return "agent_pipeline_failed";
}

const anyStage = (stages: AgentTask["stages"]) =>
  Boolean(stages?.plan || stages?.testWriter || stages?.capabilityPack || stages?.ponytail);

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

    result(
      await client.rpc("append_request_event", {
        p_request_id: requestId,
        p_code: code,
        p_job_id: job.id,
        p_worker_id: workerId,
      }),
    );

    console.log(JSON.stringify({ event: "request_progress", requestId, code }));
  };

  const lease = new AbortController();
  const stopHeartbeat = startHeartbeat(client, job.id, workerId, 60_000, () => lease.abort());
  let request: Tables<"agent_requests"> | null | undefined;

  try {
    request = result(
      await client
        .from("agent_requests")
        .select("*")
        .eq("id", requestId)
        .eq("user_id", job.user_id)
        .eq("status", "running")
        .single(),
    );

    assert(request, "agent_request_missing");
    const claimed = request;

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
      () => loadSnapshot(client, claimed.base_snapshot_id, job.user_id),
    );

    // The manifest comes from the shell commit, not from the snapshot or the workspace. verifyParent later
    // checks that it hashes to what the snapshot recorded; a legacy parent (null hash) gets none.
    const runtimeManifestHash = stored.row.runtime_manifest_hash ?? null;

    const parent = {
      ...stored.manifest,
      runtimeManifestHash,
      runtimeManifest:
        runtimeManifestHash === null
          ? null
          : manifestOfCommit(options.repo, stored.row.base_shell_commit),
      files: stored.files,
      lock: stored.lock,
    };

    // Flags are pinned by the first claim. A later claim (reclaim or an answered question) reads them back
    // instead of the worker's current settings. A first flag-off claim makes no extra calls, so a later claim
    // that finds nothing saved means every flag was off: it stays off, whatever the worker's settings say now.
    const saved = job.attempt > 1 ? await loadStages(client, claimed.id) : undefined;

    const stages =
      (saved?.run_stages as AgentTask["stages"] | undefined) ??
      (job.attempt > 1 ? undefined : options.stages);

    // The pack is built from the same commit as the manifest and carries its hash; it is read-only reference.
    // Only the capabilityPack flag decides whether the agent sees it; the manifest policy applies regardless.
    const pack =
      stages?.capabilityPack && parent.runtimeManifest
        ? buildCapabilityPack(parent.runtimeManifest, (path) =>
            gitBlob(options.repo, parent.baseShellCommit, path),
          )
        : undefined;

    // The same candidate snapshot is validated and, when tests exist, tested; build it in one place.
    const candidateOf = (files: Source[]) => {
      const sourceFiles = inventory(files);
      const sourceManifestHash = hash(JSON.stringify(sourceFiles));

      return {
        ...stored,
        row: { ...stored.row, source_manifest_hash: sourceManifestHash },
        manifest: { ...stored.manifest, sourceFiles, sourceManifestHash },
        files: files.map((file) => ({ ...file, sha256: hash(file.bytes) })),
      };
    };

    const buildRow = {
      ...build,
      id: job.id,
      test_render_failure: false,
      public_env: options.publicEnv,
    };

    const runTests: AgentTask["runTests"] =
      options.runTests ??
      (options.runnerTests
        ? async (frozen, files) => {
            const results = await testInRunner(
              options.repo,
              buildRow,
              candidateOf(files),
              frozen.files.map((file) => ({ path: file.path, content: file.content })),
            );

            return criteriaFromFiles(frozen, results);
          }
        : undefined);

    // Cheap refusal first: with the test writer on and nothing to run its tests, a publish can never pass.
    if (claimed.publish_requested && stages?.testWriter && !runTests) {
      throw new CriteriaUnmetError();
    }

    if (anyStage(stages) && !saved) {
      await saveStage(client, job.id, workerId, stages, null, null);
    }

    const clarification =
      claimed.clarify_requested && job.attempt > 1
        ? await loadAnswer(client, claimed.id)
        : undefined;

    const generated = await generateSnapshot({
      parent,
      report,
      request: request.request_text,
      outputRoot: options.outputRoot,
      contract: await readFile(join(options.repo, "packages/shell-api/src/index.d.ts")),
      pack,
      edit: options.edit,
      plan: options.plan,
      testWriter: options.testWriter,
      runTests,
      stages,
      clarification,
      signal: lease.signal,
      resume: saved?.stage_state ? (saved.stage_state as unknown as StageState) : undefined,
      checkpoint: async (state) => {
        try {
          await saveStage(client, job.id, workerId, stages, state.configHash, state);
        } catch (error) {
          // A checkpoint only speeds up a resume. Losing the lease is the one failure that must stop the run.
          if (error instanceof StageWriteFencedError) {
            lease.abort();
            throw error;
          }

          trace("agent_checkpoint_failed", { errors: safeErrorChain(error) });
        }
      },
      validate: async (files) => {
        try {
          return await traceSpan("runner_validation", { files: files.length }, () =>
            validateInRunner(options.repo, buildRow, candidateOf(files)),
          );
        } catch (error) {
          if (error instanceof SnapshotValidationError) {
            throw new RepairableValidationError(error.diagnostics);
          }

          throw error;
        }
      },
    });

    // With a stage bar on, a publish needs every testable criterion passed. Not run counts as not passed.
    if (claimed.publish_requested && generated.criteriaMet === false) {
      throw new CriteriaUnmetError();
    }

    assert(
      (await options.head(build.platform, build.runtime_version)).group ===
        request.expected_group_id,
      "eas_head_changed",
    );

    // Storing a child snapshot is not fenced by job id in the database, so check the lease right before it.
    if (lease.signal.aborted) {
      throw new Error("agent_lease_lost");
    }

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
            {
              plan: generated.plan,
              tests: generated.tests,
              criteria: generated.criteria,
              clarificationSha256: generated.clarificationSha256,
              run: generated.run,
            },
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

    // Lease lost: another claim may own the request now, so this worker must not touch its state again.
    if (lease.signal.aborted && !completionStarted) {
      throw new Error("agent_lease_lost", { cause: error });
    }

    if (!completionStarted) {
      if (
        error instanceof PlanUncertainError &&
        request?.clarify_requested &&
        (await park(client, job.id, workerId, error.reasons, options.clarificationTtlSeconds))
      ) {
        return {
          jobId: job.id,
          requestId,
          awaitingUser: true as const,
          reasons: [...error.reasons],
        };
      }

      result(
        await client.rpc("finish_agent_job", {
          p_job_id: job.id,
          p_worker_id: workerId,
          p_error_code: failureCodeFor(error),
        }),
      );
    }

    // Do not persist provider errors or source-origin diagnostics in API-visible rows/logs.
    throw new Error(completionStarted ? "agent_completion_uncertain" : failureCodeFor(error), {
      cause: error,
    });
  } finally {
    stopHeartbeat();
  }
}

async function loadStages(client: Client, requestId: string) {
  return (
    result(
      await client
        .from("agent_request_stages")
        .select("run_stages,stage_state")
        .eq("request_id", requestId)
        .maybeSingle(),
    ) ?? undefined
  );
}

async function loadAnswer(client: Client, requestId: string) {
  const row = result(
    await client
      .from("request_clarifications")
      .select("answer")
      .eq("request_id", requestId)
      .maybeSingle(),
  );

  return row?.answer ?? undefined;
}

/** The database fenced this write: the job is no longer this worker's. */
export class StageWriteFencedError extends Error {
  constructor() {
    super("agent_lease_lost");
    this.name = "StageWriteFencedError";
  }
}

/** Fenced by job id and worker id in the database, so a worker that lost its lease cannot write. */
async function saveStage(
  client: Client,
  jobId: string,
  workerId: string,
  stages: AgentTask["stages"],
  configHash: string | null,
  state: StageState | null,
) {
  const { error } = await client.rpc("save_agent_stage", {
    p_job_id: jobId,
    p_worker_id: workerId,
    p_run_stages: json(stages ?? {}),
    p_config_hash: configHash as string,
    p_state: (state ? json(state) : null) as Json,
  });

  if (error) {
    // `select ... strict` finds no row for a job or request that is not running under this worker.
    if (error.code === "P0002" || /job_not_running|no rows/.test(error.message ?? "")) {
      throw new StageWriteFencedError();
    }

    throw new Error(`supabase_operation_failed:${error.code ?? "unknown"}`);
  }
}

/**
 * True when the request is now waiting for the user. The RPC is idempotent, so a transient failure (or a
 * lost response) is retried; false only when the database says it cannot be asked (asked once already, or
 * the client did not opt in), and the caller then ends the request with a fixed code instead.
 */
export async function park(
  client: Client,
  jobId: string,
  workerId: string,
  reasons: readonly string[],
  ttlSeconds = CLARIFICATION_TTL_SECONDS,
) {
  for (let attempt = 1; ; attempt++) {
    // The raw response, not result(): result() keeps only the error code, which cannot tell a refusal apart.
    const { error } = await client
      .rpc("park_agent_request", {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_reasons: [...reasons],
        p_ttl_seconds: ttlSeconds,
      })
      .then(
        (response) => response,
        (thrown: unknown) => ({
          error: { message: String((thrown as Error)?.message), code: "network" },
        }),
      );

    if (!error) {
      return true;
    }

    if (/clarification_already_asked|clarification_not_requested/.test(error.message ?? "")) {
      return false;
    }

    if (attempt >= 3) {
      throw new Error(`supabase_operation_failed:${error.code ?? "unknown"}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
  }
}
