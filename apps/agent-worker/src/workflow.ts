import { validateSources, type Source } from "@morph/validation";
import { Workspace } from "./workspace.ts";
import { sealSnapshot, verifyParent, type ParentSnapshot } from "./snapshot.ts";
import { trace, traceSpan } from "../../build-worker/src/trace.ts";
import { failureKindOf, type FailureKind } from "./failures.ts";
import { Budget } from "./budget.ts";
import { FeedbackLog } from "./feedback.ts";
import { compileSignature, escalate, MODELS } from "./routing.ts";
import { CODE_PROFILE, PLAN_PROFILE, type StageProfile } from "./profiles.ts";
import { createRunConfig, type RunConfig, type StageFlags } from "./runconfig.ts";
import {
  PlanUncertainError,
  PlanValidationError,
  parsePlan,
  planBlocksCoding,
  planSummary,
  type Plan,
} from "./plan.ts";

export interface Attempt {
  attempt: number;
  model: string;
  /** Stable outcome string, kept as-is for stored snapshot metadata. */
  outcome: string;
  stage: "plan" | "edit" | "static" | "runner" | "complete";
  /** Set when the attempt failed. */
  failure?: FailureKind;
  /** Content-free fingerprint of the failure, used to detect repeats. */
  signature?: string;
}

export interface AgentTask {
  parent: ParentSnapshot;
  request: string;
  contract: Buffer;
  outputRoot: string;
  edit(
    workspace: Workspace,
    model: string,
    prompt: string,
    report?: (code: string) => Promise<void>,
    run?: { timeoutMs: number; profile: StageProfile },
  ): Promise<void>;
  report?(code: string): Promise<void>;
  /**
   * Read-only planning session (PLAN_PROFILE); returns the planner's final message. Required when the plan
   * stage is on: the run fails closed rather than skipping it.
   */
  plan?(
    workspace: Workspace,
    model: string,
    prompt: string,
    run: { timeoutMs: number; profile: StageProfile },
  ): Promise<string>;
  /** Stage flags for this request. Read once into the run config; nothing re-reads them mid-run. */
  stages?: Partial<StageFlags>;
  validate(files: Source[]): Promise<Record<string, unknown>>;
  /** Injectable for tests. Defaults: a fresh Budget and a real timer. */
  budget?: Budget;
  sleep?(ms: number): Promise<void>;
}

/** Repair attempts (policy/compile failures) per run. Transient retries do not count against this. */
export const MAX_REPAIR_ATTEMPTS = 3;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Routing by failure class:
 * - policy / compile: repair in a new session; spends one of MAX_REPAIR_ATTEMPTS. Opus once a failure repeats.
 * - transient (rate limit, overload, timeout): wait and rerun the same stage, at most MAX_TRANSIENT_RETRIES
 *   per run, never spending a repair attempt.
 * - fatal (authentication, quota, unknown): end the run with the original error.
 * - budget gone before another session can usefully start: `agent_budget_exhausted`.
 */
export async function generateSnapshot(task: AgentTask) {
  verifyParent(task.parent);

  if (!task.request.trim() || task.request.length > 4000) {
    throw new Error("invalid_request");
  }

  if (task.stages?.plan && !task.plan) {
    throw new Error("agent_plan_unavailable");
  }

  const workspace = await Workspace.create(task.parent.files, task.contract);
  const budget = task.budget ?? new Budget();
  const sleep = task.sleep ?? wait;
  const attempts: Attempt[] = [];
  const feedback = new FeedbackLog();
  const profile = CODE_PROFILE; // The only stage today; later stages pick their own profile.

  // Pinned once, before the first session. Repair attempts read it but nothing can change it.
  const runConfig = createRunConfig({
    profile,
    totalMs: budget.totalMs,
    maxRepairAttempts: MAX_REPAIR_ATTEMPTS,
    stages: task.stages,
  });

  trace("agent_run_config", {
    configHash: runConfig.configHash,
    promptHash: runConfig.promptHash,
    promptVersion: runConfig.promptVersion,
    profile: runConfig.profile,
    totalMs: runConfig.budget.totalMs,
  });

  let transientRetries = 0;
  let plan: Plan | undefined;

  const repairsUsed = () =>
    attempts.filter((item) => item.failure === "policy" || item.failure === "compile").length;

  try {
    if (runConfig.stages.plan) {
      plan = await planStage();
    }

    while (repairsUsed() < runConfig.budget.maxRepairAttempts) {
      if (!budget.canAfford()) {
        trace("agent_budget_exhausted", { remainingMs: budget.remainingMs() });
        throw new Error("agent_budget_exhausted");
      }

      const attempt = repairsUsed() + 1;
      const model = escalate(attempts, attempt === runConfig.budget.maxRepairAttempts);
      trace("agent_attempt_started", { model, attempt, configHash: runConfig.configHash });

      // Fresh SDK session each time. Validation feedback is bounded data.
      const prompt = JSON.stringify({
        request: task.request,
        attempt,
        validationFeedback: feedback.render(),
      });

      await task.report?.(`agent_${model}`);

      try {
        await traceSpan("agent_edit", { model, attempt }, () =>
          task.edit(workspace, model, prompt, task.report, {
            timeoutMs: budget.sessionTimeoutMs(runConfig.budget.sessionCapMs),
            profile,
          }),
        );
      } catch (error) {
        const failure = failureKindOf(error);
        trace("agent_edit_failed", { model, attempt, failure });

        if (failure !== "transient" || transientRetries >= runConfig.budget.maxTransientRetries) {
          throw error;
        }

        const delay = runConfig.budget.transientWaitsMs[transientRetries]!;

        if (!budget.canAfford(delay)) {
          trace("agent_budget_exhausted", { remainingMs: budget.remainingMs() });
          throw new Error("agent_budget_exhausted", { cause: error });
        }

        transientRetries++;

        attempts.push({
          attempt,
          model,
          outcome: "edit_transient_retry",
          stage: "edit",
          failure: "transient",
        });

        trace("agent_transient_retry", { model, attempt, retry: transientRetries, waitMs: delay });
        await sleep(delay);
        continue;
      }

      const files = await workspace.collect(); // New detached bytes; SDK is closed before validation.
      await task.report?.("static_check");
      const issues = validateSources(files, task.parent.files);

      trace("static_validation_result", {
        files: files.length,
        issues: issues.length,
        outcome: issues.length ? "failed" : "passed",
      });

      for (const issue of issues.slice(0, 30)) {
        trace("static_validation_issue", { code: issue.code, path: `user-app/${issue.path}` });
      }

      if (issues.length) {
        await task.report?.("repair_static");
        feedback.add("static", attempt, JSON.stringify(issues.slice(0, 30)));

        attempts.push({
          attempt,
          model,
          outcome: "static_validation_failed",
          stage: "static",
          failure: "policy",
          signature: [...new Set(issues.map((issue) => issue.code))].sort().join(","),
        });

        continue;
      }

      let validation;

      try {
        await task.report?.("runner_validation");
        validation = await traceSpan("validation", {}, () => task.validate(files));
      } catch (error) {
        // The validator reports only controlled codes/isolated compiler diagnostics.
        if (!(error instanceof RepairableValidationError)) {
          throw error;
        }

        await task.report?.("repair_compiler");
        feedback.add("runner", attempt, error.message);

        attempts.push({
          attempt,
          model,
          outcome: "runner_validation_failed",
          stage: "runner",
          failure: "compile",
          signature: compileSignature(error.message),
        });

        continue;
      }

      attempts.push({ attempt, model, outcome: "passed", stage: "complete" });

      const sealed = await traceSpan("seal_snapshot", {}, () =>
        sealSnapshot(
          task.outputRoot,
          task.parent,
          files,
          task.request,
          recordedValidation(validation, attempts, runConfig, plan),
        ),
      );

      trace("agent_attempt_completed", {
        model,
        attempt,
        snapshotId: sealed.manifest.snapshotId,
        configHash: runConfig.configHash,
      });

      return { ...sealed, attempts, validation, runConfig, plan };
    }

    throw new Error("agent_repair_exhausted");
  } finally {
    await workspace.dispose();
  }

  /**
   * One read-only session that must end in a valid, confident plan. A bad plan is not retried (the failure
   * is "plan", spends no repair attempt); transient provider errors share the run's transient budget. The
   * plan is only checked and counted here: it is not handed to the coding session.
   */
  async function planStage(): Promise<Plan> {
    const model = MODELS.initial;
    const prompt = JSON.stringify({ request: task.request });
    let raw: string;

    for (;;) {
      if (!budget.canAfford()) {
        trace("agent_budget_exhausted", { remainingMs: budget.remainingMs() });
        throw new Error("agent_budget_exhausted");
      }

      trace("agent_plan_started", { model, configHash: runConfig.configHash });

      try {
        raw = await traceSpan("agent_plan", { model }, () =>
          task.plan!(workspace, model, prompt, {
            timeoutMs: budget.sessionTimeoutMs(PLAN_PROFILE.timeoutMs),
            profile: PLAN_PROFILE,
          }),
        );

        break;
      } catch (error) {
        const failure = failureKindOf(error);
        trace("agent_plan_failed", { model, failure });

        if (failure !== "transient" || transientRetries >= runConfig.budget.maxTransientRetries) {
          throw error;
        }

        const delay = runConfig.budget.transientWaitsMs[transientRetries]!;

        if (!budget.canAfford(delay)) {
          trace("agent_budget_exhausted", { remainingMs: budget.remainingMs() });
          throw new Error("agent_budget_exhausted", { cause: error });
        }

        transientRetries++;

        // Not a repair attempt (number 0, never counted), but the record explains the shared wait budget.
        attempts.push({
          attempt: 0,
          model,
          outcome: "plan_transient_retry",
          stage: "plan",
          failure: "transient",
        });

        trace("agent_transient_retry", { model, retry: transientRetries, waitMs: delay });
        await sleep(delay);
      }
    }

    let parsed: Plan;

    try {
      parsed = parsePlan(raw, task.parent.files);
    } catch (error) {
      if (error instanceof PlanValidationError) {
        trace("agent_plan_invalid", {
          model,
          outcome: "invalid",
          reason: error.reason,
          failure: "plan",
          configHash: runConfig.configHash,
        });
      }

      throw error;
    }

    const blocked = planBlocksCoding(parsed);
    const { files, criteria } = planSummary(parsed);

    trace("agent_plan_completed", {
      model,
      outcome: blocked ? "uncertain" : "valid",
      files,
      criteria,
      configHash: runConfig.configHash,
    });

    if (blocked) {
      throw new PlanUncertainError();
    }

    return parsed;
  }
}

/**
 * The validation record kept with a snapshot, both sealed locally and stored: the validator's own output
 * plus the attempts and the pinned run config. The run's own fields win over anything the validator returns.
 */
export function recordedValidation(
  validation: Record<string, unknown>,
  attempts: readonly Attempt[],
  runConfig: RunConfig,
  plan?: Plan,
) {
  // The plan appears as counts only, and only when the stage ran, so a flag-off record is unchanged.
  const recorded: Record<string, unknown> = { ...validation, attempts, runConfig };

  if (plan) {
    recorded.plan = planSummary(plan);
  } else {
    delete recorded.plan; // Only the run itself may claim a plan ran.
  }

  return recorded;
}

export class RepairableValidationError extends Error {}
