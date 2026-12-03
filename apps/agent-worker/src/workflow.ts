import {
  importPolicy,
  validateSources,
  verifyCapabilityPack,
  type CapabilityPack,
  type Source,
} from "@morph/validation";
import { createHash } from "node:crypto";
import { appMap } from "./appmap.ts";
import { Workspace } from "./workspace.ts";
import { sealSnapshot, verifyParent, type ParentSnapshot } from "./snapshot.ts";
import { trace, traceSpan } from "../../build-worker/src/trace.ts";
import { failureKindOf, type FailureKind } from "./failures.ts";
import { Budget } from "./budget.ts";
import type { SessionUsage } from "./claude.ts";
import { FeedbackLog } from "./feedback.ts";
import { debugArtifacts } from "../../build-worker/src/debug-artifacts.ts";
import { compileSignature, escalate, MODELS } from "./routing.ts";
import { loadPonytail } from "./ponytail.ts";
import { codeProfile, planProfile, TEST_PROFILE, type StageProfile } from "./profiles.ts";
import { createRunConfig, type RunConfig, type StageFlags } from "./runconfig.ts";
import {
  PlanDependencyError,
  PlanUncertainError,
  PlanValidationError,
  parsePlan,
  planBlock,
  planSummary,
  type Plan,
} from "./plan.ts";
import {
  TestsValidationError,
  criteriaMet,
  assertionForWriter,
  failureSignatures,
  mergeRevision,
  notRunReport,
  parseTests,
  reportCounts,
  suspectCriteria,
  testsIntact,
  testsSummary,
  weakenedCriteria,
  type CriteriaReport,
  type FrozenTests,
  type TestRun,
} from "./tests.ts";

export interface Attempt {
  attempt: number;
  model: string;
  /** Stable outcome string, kept as-is for stored snapshot metadata. */
  outcome: string;
  stage: "plan" | "tests" | "edit" | "static" | "runner" | "criteria" | "complete";
  /** Set when the attempt failed. */
  failure?: FailureKind;
  /** Content-free fingerprint of the failure, used to detect repeats. */
  signature?: string;
}

/** Validated stage output kept between claims. Raw test form, so it is parsed and hashed again on resume. */
export interface StageState {
  configHash: string;
  plan?: Plan;
  tests?: { testIds: string[]; tests: { path: string; content: string }[]; hash: string };
  /** sha256 of the clarification the stages were produced with; a stage made without it is not reused with it. */
  clarification?: string;
}

/** Options of one SDK session as the workflow passes them on. `usage` reports the session's cost. */
export interface SessionRun {
  timeoutMs: number;
  profile: StageProfile;
  signal?: AbortSignal;
  usage?: (usage: SessionUsage) => void;
}

/** Cost and time of a whole run, summed over its sessions. Numbers only. */
export class RunMetrics {
  sessions = 0;

  costUsd = 0;

  inputTokens = 0;

  outputTokens = 0;

  sessionMs = 0;

  readonly started = Date.now();

  add(usage: SessionUsage) {
    this.sessions += 1;
    this.costUsd += usage.costUsd;
    this.inputTokens += usage.inputTokens;
    this.outputTokens += usage.outputTokens;
    this.sessionMs += usage.durationMs;
  }

  summary() {
    return {
      sessions: this.sessions,
      costUsd: Math.round(this.costUsd * 1e6) / 1e6,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      sessionMs: this.sessionMs,
      durationMs: Date.now() - this.started,
    };
  }
}

export interface AgentTask {
  parent: ParentSnapshot;
  request: string;
  contract: Buffer;
  /** Read-only reference for the parent's runtime; only valid together with, and for, its manifest. */
  pack?: CapabilityPack;
  outputRoot: string;
  edit(
    workspace: Workspace,
    model: string,
    prompt: string,
    report?: (code: string) => Promise<void>,
    run?: SessionRun,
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
    run: SessionRun,
    report?: (code: string) => Promise<void>,
  ): Promise<string>;
  /**
   * Tool-less test-writing session (TEST_PROFILE); returns its final message. It gets an empty stand-in
   * workspace, never the real one. Required when the test writer stage is on.
   */
  testWriter?(
    workspace: Workspace,
    model: string,
    prompt: string,
    run: SessionRun,
  ): Promise<string>;
  /**
   * Runs the frozen tests against the candidate sources in isolation and reports per criterion. Without
   * it every criterion is `not_run`, which never counts as passed.
   */
  runTests?(tests: FrozenTests, files: Source[], plan: Plan): Promise<TestRun>;
  /** Stage output from an earlier claim of this request, used only if it matches this run's config hash. */
  resume?: StageState;
  /** Called after each stage output is validated, so a re-claimed request can skip the stage. */
  checkpoint?(state: StageState): Promise<void>;
  /** The user's answer to a clarifying question. Extra context for the stages; the request text itself is unchanged. */
  clarification?: string;
  /** Aborted when the job lease is lost; the run stops at the next safe point. */
  signal?: AbortSignal;
  /** Stage flags for this request. Read once into the run config; nothing re-reads them mid-run. */
  stages?: Partial<StageFlags>;
  validate(files: Source[]): Promise<Record<string, unknown>>;
  /** Injectable for tests. Defaults: a fresh Budget and a real timer. */
  budget?: Budget;
  sleep?(ms: number): Promise<void>;
}

/** Repair attempts (policy/compile failures) per run. Transient retries do not count against this. */
export const MAX_REPAIR_ATTEMPTS = 3;

/** Times per run the tests of a repeatedly failing criterion may be rewritten. Costs no repair attempt. */
export const MAX_TEST_REVISIONS = 1;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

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

  // The flag decides only whether the agent is shown the pack. The manifest's import and native policy is
  // enforced below either way, so turning the pack off never relaxes what a run may import.
  const pack = task.stages?.capabilityPack ? task.pack : undefined;

  if (pack) {
    if (!task.parent.runtimeManifest) {
      throw new Error("agent_pack_without_manifest");
    }

    verifyCapabilityPack(pack, task.parent.runtimeManifest);
  }

  if (!task.request.trim() || task.request.length > 4000) {
    throw new Error("invalid_request");
  }

  if (task.stages?.plan && !task.plan) {
    throw new Error("agent_plan_unavailable");
  }

  // The tests are written from the plan, so a test writer without a plan has nothing to work from.
  if (task.stages?.testWriter && !task.stages.plan) {
    throw new Error("agent_test_writer_requires_plan");
  }

  if (task.stages?.testWriter && !task.testWriter) {
    throw new Error("agent_test_writer_unavailable");
  }

  const workspace = await Workspace.create(task.parent.files, task.contract, pack);
  const budget = task.budget ?? new Budget();
  const sleep = task.sleep ?? wait;
  const attempts: Attempt[] = [];
  const feedback = new FeedbackLog();
  const debug = debugArtifacts();
  const metrics = new RunMetrics();
  // Loaded once, hash-checked, and used for every session of the run, so repair attempts get the same text.
  const ponytail = task.stages?.ponytail ? loadPonytail() : undefined;
  const planStageProfile = planProfile(task.parent.runtimeManifest);
  const allowedPackages = importPolicy(task.parent.runtimeManifest).value;
  const profile = codeProfile(task.parent.runtimeManifest, Boolean(pack), ponytail?.text); // The coding stage; the others pick their own profile.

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
  let tests: FrozenTests | undefined;
  let criteria: CriteriaReport | undefined;
  let testRun: TestRun | undefined;
  let lastSignatures: Record<string, string> | undefined;
  let lastCodeHash: string | undefined;
  let testRevisions = 0;

  // Stage events reach the user only when a stage flag is on, so a flag-off run looks exactly as before.
  const staged = runConfig.stages.plan || runConfig.stages.testWriter;
  const announce = (code: string) => (staged ? task.report?.(code) : undefined);

  const repairsUsed = () =>
    attempts.filter((item) => item.failure === "policy" || item.failure === "compile").length;

  // A lost lease means another worker may own the request; stop before doing or writing anything more.
  const alive = () => {
    if (task.signal?.aborted) {
      throw new Error("agent_lease_lost");
    }
  };

  try {
    if (runConfig.stages.plan) {
      const resumed = resumedPlan();

      if (resumed) {
        plan = resumed;
        trace("agent_stage_resumed", { stage: "plan", configHash: runConfig.configHash });
      } else {
        await announce("stage_plan");
        plan = await planStage();
        await task.checkpoint?.(stageState(plan));
      }
    }

    if (runConfig.stages.testWriter && plan) {
      const resumed = resumedTests(plan);

      if (resumed) {
        tests = resumed;
        trace("agent_stage_resumed", { stage: "tests", configHash: runConfig.configHash });
      } else {
        await announce("stage_tests");
        tests = await testStage(plan);
        await task.checkpoint?.(stageState(plan, tests));
      }
    }

    if (plan) {
      debug.write("plan.json", JSON.stringify(plan, null, 2));
    }

    for (const file of tests?.files ?? []) {
      debug.write(`tests/${file.path.replace(/^tests\//, "")}`, file.content);
    }

    await announce("stage_code");

    while (repairsUsed() < runConfig.budget.maxRepairAttempts) {
      alive();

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
        ...(task.clarification ? { clarification: task.clarification } : {}),
        attempt,
        validationFeedback: feedback.render(),
        // What the run will be judged on, only when the tests exist; a flag-off prompt is unchanged.
        ...(tests && plan ? { acceptance: acceptanceFor(plan, tests) } : {}),
        // The planner's file layout and chosen libraries. Data for the coder to follow; it cannot override policy.
        ...(plan ? { plan: planFor(plan) } : {}),
      });

      debug.write(
        `attempt-${attempt}/prompt.json`,
        JSON.stringify({ model, ...JSON.parse(prompt) }, null, 2),
      );

      await task.report?.(`agent_${model}`);

      try {
        await traceSpan("agent_edit", { model, attempt }, () =>
          task.edit(workspace, model, prompt, task.report, {
            timeoutMs: budget.sessionTimeoutMs(runConfig.budget.sessionCapMs),
            profile,
            signal: task.signal,
            usage: (usage) => metrics.add(usage),
          }),
        );
      } catch (error) {
        alive();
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

      alive();
      const files = await workspace.collect(); // New detached bytes; SDK is closed before validation.

      for (const file of files) {
        debug.write(`attempt-${attempt}/files/${file.path}`, file.bytes);
      }

      await task.report?.("static_check");
      const issues = validateSources(files, task.parent.files, false, task.parent.runtimeManifest);

      trace("static_validation_result", {
        files: files.length,
        issues: issues.length,
        outcome: issues.length ? "failed" : "passed",
      });

      for (const issue of issues.slice(0, 30)) {
        trace("static_validation_issue", { code: issue.code, path: `user-app/${issue.path}` });
      }

      if (issues.length) {
        debug.write(`attempt-${attempt}/static-issues.json`, JSON.stringify(issues, null, 2));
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

      const missing = plan ? missingPlannedFiles(plan, files) : [];
      const unused = plan ? unusedPlannedLibraries(plan, files) : [];

      const deviation = [
        missing.length ? "plan_files_missing" : "",
        unused.length ? "plan_uses_missing" : "",
        sha256(JSON.stringify([missing, unused])).slice(0, 12),
      ]
        .filter(Boolean)
        .join(",");

      // Asked for once. A coder that was told and still chose otherwise, or the last attempt, is not failed
      // for layout alone: the validators and the criteria are the gate for correctness.
      const demand =
        (missing.length > 0 || unused.length > 0) &&
        attempt < runConfig.budget.maxRepairAttempts &&
        !attempts.some((item) => item.outcome === "plan_deviation" && item.signature === deviation);

      if (missing.length || unused.length) {
        trace(demand ? "plan_deviation" : "plan_deviation_accepted", {
          missing: missing.length,
          unused: unused.length,
        });
      }

      if (demand) {
        debug.write(
          `attempt-${attempt}/plan-deviation.json`,
          JSON.stringify(
            { plannedFilesNotCreated: missing, plannedLibrariesNotImported: unused },
            null,
            2,
          ),
        );

        await task.report?.("repair_static");

        feedback.add(
          "plan",
          attempt,
          JSON.stringify({ plannedFilesNotCreated: missing, plannedLibrariesNotImported: unused }),
        );

        attempts.push({
          attempt,
          model,
          outcome: "plan_deviation",
          stage: "static",
          failure: "policy",
          signature: deviation,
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

        debug.write(`attempt-${attempt}/runner-diagnostics.txt`, error.message);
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

      // Validation can take minutes; a lost lease must not go on to run tests, seal or store anything.
      alive();

      if (tests && plan) {
        await announce("stage_checks");
        testRun = await criteriaStage(tests, plan, files);

        // The same assertion failing again after the code changed points at the test, not the code. The test
        // writer gets one chance per run to fix those files, and the new tests run against the same code at
        // once, so a wrong test does not cost a repair attempt.
        // Only counts when the code actually changed since the last run and the stronger model has had its turn:
        // a coder that left the files alone, or that has not yet been escalated, is not evidence about the test.
        const codeHash = sha256(
          files.map((file) => `${file.path}:${file.bytes.toString("base64")}`).join("\n"),
        );

        const suspect =
          model !== MODELS.initial && lastCodeHash !== undefined && codeHash !== lastCodeHash
            ? suspectCriteria(lastSignatures, testRun)
            : [];

        if (suspect.length && testRevisions < MAX_TEST_REVISIONS && budget.canAfford()) {
          testRevisions++;
          const revised = await reviseTests(tests, plan, suspect, testRun);

          if (revised) {
            tests = revised;
            await task.checkpoint?.(stageState(plan, tests));

            for (const file of tests.files) {
              debug.write(`attempt-${attempt}/revised-tests/${file.path}`, file.content);
            }

            testRun = await criteriaStage(tests, plan, files);
          }
        }

        lastSignatures = failureSignatures(testRun);
        lastCodeHash = codeHash;
        criteria = testRun.report;
        const failed = plan.criteria.filter((item) => criteria![item.id] === "failed");

        debug.write(
          `attempt-${attempt}/criteria.json`,
          JSON.stringify({ report: testRun.report, messages: testRun.messages }, null, 2),
        );

        if (failed.length) {
          await task.report?.("repair_compiler");

          feedback.add(
            "criteria",
            attempt,
            criteriaFeedback(
              failed.map((item) => item.id),
              testRun,
            ),
          );

          attempts.push({
            attempt,
            model,
            outcome: "criteria_failed",
            stage: "criteria",
            failure: "compile",
            signature: failed.map((item) => item.id).join(","),
          });

          continue;
        }
      }

      attempts.push({ attempt, model, outcome: "passed", stage: "complete" });

      const run = runRecord({
        runConfig,
        plan,
        attempts,
        metrics: metrics.summary(),
        runtimeManifestHash: task.parent.runtimeManifestHash ?? null,
        packShown: Boolean(pack),
        ponytail: ponytail ? { commit: ponytail.commit, sha256: ponytail.sha256 } : null,
      });

      trace("agent_run_summary", {
        configHash: runConfig.configHash,
        promptVersion: runConfig.promptVersion,
        attempt: attempts.length,
        ...run.usage,
      });

      const record = {
        plan,
        tests: tests && { ...testsSummary(tests), hash: tests.hash },
        criteria,
        clarificationSha256: task.clarification ? sha256(task.clarification) : undefined,
        run,
      };

      const sealed = await traceSpan("seal_snapshot", {}, () =>
        sealSnapshot(
          task.outputRoot,
          task.parent,
          files,
          task.request,
          recordedValidation(validation, attempts, runConfig, record),
        ),
      );

      trace("agent_attempt_completed", {
        model,
        attempt,
        snapshotId: sealed.manifest.snapshotId,
        configHash: runConfig.configHash,
      });

      return {
        ...sealed,
        attempts,
        validation,
        runConfig,
        plan,
        tests: record.tests,
        criteria,
        clarificationSha256: record.clarificationSha256,
        run,
        criteriaMet: plan && tests ? criteriaMet(plan, criteria ?? notRunReport(plan)) : undefined,
      };
    }

    throw new Error("agent_repair_exhausted");
  } finally {
    await workspace.dispose();
  }

  function stageState(planned: Plan, frozen?: FrozenTests): StageState {
    return {
      configHash: runConfig.configHash,
      ...(task.clarification ? { clarification: sha256(task.clarification) } : {}),
      plan: planned,
      ...(frozen
        ? {
            tests: {
              testIds: [...frozen.testIds],
              tests: frozen.files.map((file) => ({ path: file.path, content: file.content })),
              hash: frozen.hash,
            },
          }
        : {}),
    };
  }

  /** Stored output is reusable only for the same config and the same clarification (or none). */
  function sameBasis(saved: StageState): boolean {
    return (
      saved.configHash === runConfig.configHash &&
      saved.clarification === (task.clarification ? sha256(task.clarification) : undefined)
    );
  }

  /** A stored plan counts only for the same config and only if it still passes the same checks. */
  function resumedPlan(): Plan | undefined {
    const saved = task.resume;

    if (!saved?.plan || !sameBasis(saved)) {
      return undefined;
    }

    try {
      const parsed = parsePlan(JSON.stringify(saved.plan), task.parent.files, allowedPackages);

      return planBlock(parsed, allowedPackages) ? undefined : parsed;
    } catch {
      return undefined;
    }
  }

  function resumedTests(planned: Plan): FrozenTests | undefined {
    const saved = task.resume;

    if (!saved?.tests || !sameBasis(saved)) {
      return undefined;
    }

    try {
      const frozen = parseTests(
        JSON.stringify({
          schemaVersion: 1,
          testIds: saved.tests.testIds,
          tests: saved.tests.tests,
        }),
        planned,
      );

      // The stored hash was computed when the set was frozen; recomputing it from the same bytes proves nothing.
      return testsIntact(frozen) && frozen.hash === saved.tests.hash ? frozen : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * One stage session with the run's shared transient budget. Returns the final message; an invalid
   * result is the caller's business. Plan and test sessions both go through here.
   */
  async function stageSession(
    stage: "plan" | "tests",
    model: string,
    stageProfile: StageProfile,
    call: (timeoutMs: number) => Promise<string>,
  ): Promise<string> {
    for (;;) {
      alive();

      if (!budget.canAfford()) {
        trace("agent_budget_exhausted", { remainingMs: budget.remainingMs() });
        throw new Error("agent_budget_exhausted");
      }

      trace(`agent_${stage}_started`, { model, configHash: runConfig.configHash });

      try {
        return await traceSpan(`agent_${stage}`, { model }, () =>
          call(budget.sessionTimeoutMs(stageProfile.timeoutMs)),
        );
      } catch (error) {
        alive();
        const failure = failureKindOf(error);
        trace(`agent_${stage}_failed`, { model, failure });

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
          outcome: `${stage}_transient_retry`,
          stage,
          failure: "transient",
        });

        trace("agent_transient_retry", { model, retry: transientRetries, waitMs: delay });
        await sleep(delay);
      }
    }
  }

  /**
   * One read-only session that must end in a valid, confident plan. An invalid plan is asked for again
   * (fixed reason word only, never the plan text) up to maxRetries times; it spends no repair attempt.
   * Unsure or dependency plans are not retried: asking again will not change what the user needs to say.
   * The plan is also handed to the coding session (its file layout and chosen libraries). A planned new file
   * that is never written, or a chosen library that is never imported, is sent back once as repair feedback.
   */
  async function planStage(): Promise<Plan> {
    const model = MODELS.initial;
    const maxRetries = runConfig.plan?.maxRetries ?? 0;
    let retry: string | undefined;

    for (let round = 0; ; round++) {
      const prompt = JSON.stringify({
        request: task.request,
        ...(task.clarification ? { clarification: task.clarification } : {}),
        ...(retry ? { retry } : {}),
      });

      const raw = await stageSession("plan", model, planStageProfile, (timeoutMs) =>
        task.plan!(
          workspace,
          model,
          prompt,
          {
            timeoutMs,
            profile: planStageProfile,
            signal: task.signal,
            usage: (usage) => metrics.add(usage),
          },
          staged ? task.report : undefined,
        ),
      );

      let parsed: Plan;

      try {
        parsed = parsePlan(raw, task.parent.files, allowedPackages);
      } catch (error) {
        if (!(error instanceof PlanValidationError)) {
          throw error;
        }

        trace("agent_plan_invalid", {
          model,
          outcome: "invalid",
          reason: error.reason,
          failure: "plan",
          retry: round,
          configHash: runConfig.configHash,
        });

        if (round >= maxRetries || !budget.canAfford()) {
          throw error;
        }

        attempts.push({
          attempt: 0,
          model,
          outcome: "plan_invalid_retry",
          stage: "plan",
          failure: "plan",
          signature: error.reason,
        });

        retry = error.reason;
        await announce("plan_retry");
        continue;
      }

      const blocked = planBlock(parsed, allowedPackages);
      const summary = planSummary(parsed);

      trace("agent_plan_completed", {
        model,
        outcome: blocked ?? "valid",
        files: summary.files,
        criteria: summary.criteria,
        // Fixed words only (see UNCERTAIN_REASONS), never plan text.
        reasons: parsed.uncertain.reasons,
        configHash: runConfig.configHash,
      });

      if (blocked === "uncertain") {
        throw new PlanUncertainError(parsed.uncertain.reasons);
      }

      if (blocked === "dependency") {
        throw new PlanDependencyError();
      }

      return parsed;
    }
  }

  /**
   * The tool-less test writer sees the request, the plan's file paths and the testable criteria, never
   * source. Its output is frozen before coding starts and only ever goes to the isolated test run.
   */
  async function testStage(planned: Plan): Promise<FrozenTests> {
    const model = MODELS.initial;
    const maxRetries = runConfig.testWriter?.maxRetries ?? 0;
    let retry: string | undefined;

    // An empty stand-in: the session has no tools, so it cannot read this, and must not be handed the real one.
    const standIn = await Workspace.create(
      [{ path: "package.json", bytes: Buffer.from("{}") }],
      Buffer.alloc(0),
    );

    const existingApp = appMap(task.parent.files);

    try {
      for (let round = 0; ; round++) {
        const prompt = JSON.stringify({
          request: task.request,
          ...(task.clarification ? { clarification: task.clarification } : {}),
          files: planned.files,
          ...(existingApp.length ? { existingApp } : {}),
          criteria: planned.criteria
            .filter((item) => item.testable)
            .map((item) => ({ id: item.id, text: item.text })),
          ...(retry ? { retry } : {}),
        });

        const raw = await stageSession("tests", model, TEST_PROFILE, (timeoutMs) =>
          task.testWriter!(standIn, model, prompt, {
            timeoutMs,
            profile: TEST_PROFILE,
            signal: task.signal,
            usage: (usage) => metrics.add(usage),
          }),
        );

        try {
          const frozen = parseTests(raw, planned);

          trace("agent_tests_completed", {
            model,
            outcome: "valid",
            files: frozen.files.length,
            tests: frozen.testIds.length,
            sha256: frozen.hash,
            configHash: runConfig.configHash,
          });

          return frozen;
        } catch (error) {
          if (!(error instanceof TestsValidationError)) {
            throw error;
          }

          trace("agent_tests_invalid", {
            model,
            outcome: "invalid",
            reason: error.reason,
            detail: error.detail,
            failure: "tests",
            retry: round,
            configHash: runConfig.configHash,
          });

          if (round >= maxRetries || !budget.canAfford()) {
            throw error;
          }

          attempts.push({
            attempt: 0,
            model,
            outcome: "tests_invalid_retry",
            stage: "tests",
            failure: "tests",
            signature: error.reason,
          });

          retry = error.reason;
        }
      }
    } finally {
      await standIn.dispose();
    }
  }

  /**
   * Asks the test writer once to fix the tests of criteria that keep failing the same way. It sees its own
   * files and the assertion text, still no source. Only those criteria's files can change, and the result must
   * pass the same checks as a first draft. Returns nothing when the writer fails, is rejected, or changes nothing:
   * the old tests then stay in force.
   */
  async function reviseTests(
    current: FrozenTests,
    planned: Plan,
    suspect: readonly string[],
    run: TestRun,
  ): Promise<FrozenTests | undefined> {
    const model = MODELS.initial;

    const standIn = await Workspace.create(
      [{ path: "package.json", bytes: Buffer.from("{}") }],
      Buffer.alloc(0),
    );

    trace("agent_tests_revision_started", { model, criteria: suspect.length });

    try {
      const prompt = JSON.stringify({
        request: task.request,
        ...(task.clarification ? { clarification: task.clarification } : {}),
        files: planned.files,
        criteria: planned.criteria
          .filter((item) => item.testable)
          .map((item) => ({ id: item.id, text: item.text })),
        ...(appMap(task.parent.files).length ? { existingApp: appMap(task.parent.files) } : {}),
        revise: suspect.map((id) => ({
          criterion: id,
          assertion: assertionForWriter(run.messages[id] ?? ""),
          files: current.files
            .filter((file) => file.criterion === id)
            .map((file) => ({ path: file.path, content: file.content })),
        })),
      });

      const raw = await stageSession("tests", model, TEST_PROFILE, (timeoutMs) =>
        task.testWriter!(standIn, model, prompt, {
          timeoutMs,
          profile: TEST_PROFILE,
          signal: task.signal,
          usage: (usage) => metrics.add(usage),
        }),
      );

      const revised = parseTests(mergeRevision(current, raw, suspect), planned);
      const weaker = weakenedCriteria(current, revised);

      if (weaker.length) {
        trace("agent_tests_revision_completed", {
          model,
          outcome: "weakened",
          criteria: weaker.length,
        });

        return undefined;
      }

      const changed = revised.hash !== current.hash;

      trace("agent_tests_revision_completed", {
        model,
        outcome: changed ? "changed" : "unchanged",
        criteria: suspect.length,
        sha256: revised.hash,
      });

      if (changed) {
        attempts.push({
          attempt: 0,
          model,
          outcome: "tests_revised",
          stage: "tests",
          failure: "tests",
          signature: suspect.join(","),
        });
      }

      return changed ? revised : undefined;
    } catch (error) {
      alive();

      // A rejected revision is a bonus lost and the run carries on with the tests it has. Anything else (a lost
      // lease, an exhausted budget, authentication or quota) is not the revision's to hide.
      if (!(error instanceof TestsValidationError)) {
        throw error;
      }

      trace("agent_tests_revision_completed", { model, outcome: "invalid", reason: error.reason });

      return undefined;
    } finally {
      await standIn.dispose();
    }
  }

  /** Runs the frozen tests; without a runner every criterion is not_run (never passed). */
  async function criteriaStage(
    frozen: FrozenTests,
    planned: Plan,
    files: Source[],
  ): Promise<TestRun> {
    const run = task.runTests
      ? await traceSpan("criteria_run", {}, () => task.runTests!(frozen, files, planned))
      : { report: notRunReport(planned), messages: {} };

    // Only the plan's own criteria can appear, and only as one of the three words.
    const report: CriteriaReport = {};

    for (const item of planned.criteria) {
      const status = run.report[item.id];
      report[item.id] = status === "passed" || status === "failed" ? status : "not_run";
    }

    trace("agent_criteria_result", { ...reportCounts(report), criteria: planned.criteria.length });

    return { report, messages: run.messages };
  }
}

/** The part of the plan the coder gets: where the change goes and which allowed libraries to use. */
function planFor(planned: Plan) {
  return {
    files: planned.files.map((file) => ({ path: file.path, action: file.action })),
    uses: planned.uses.map((item) => ({ name: item.name, reason: item.reason })),
  };
}

/** Files the plan said to create that the coder did not write. Existing files are not the plan's to demand. */
export function missingPlannedFiles(planned: Plan, files: readonly Source[]): string[] {
  // The workspace may sit on a case-insensitive filesystem, so a case-only rename must not count as missing.
  const written = new Set(files.map((file) => `user-app/${file.path}`.toLowerCase()));

  return planned.files
    .filter((file) => file.action === "create" && !written.has(file.path.toLowerCase()))
    .map((file) => file.path);
}

/** Libraries the plan said to use that no written source imports. A missing one means the job was rebuilt by hand. */
export function unusedPlannedLibraries(planned: Plan, files: readonly Source[]): string[] {
  const imported = new Set<string>();
  const pattern = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

  for (const file of files) {
    if (!/^src\/.+\.tsx?$/.test(file.path)) {
      continue;
    }

    for (const match of file.bytes.toString("utf8").matchAll(pattern)) {
      imported.add(match[1]!);
    }
  }

  return planned.uses
    .map((item) => item.name)
    .filter(
      (name) =>
        ![...imported].some((specifier) => specifier === name || specifier.startsWith(`${name}/`)),
    );
}

/** What the coder is told it will be judged on: testable criteria and the testIDs the tests look for. */
function acceptanceFor(planned: Plan, frozen: FrozenTests) {
  return {
    criteria: planned.criteria
      .filter((item) => item.testable)
      .map((item) => ({ id: item.id, text: item.text })),
    testIds: frozen.testIds,
  };
}

/** Failed criteria with a short assertion message each; this reaches the coder and nothing else. */
function criteriaFeedback(failed: readonly string[], run: TestRun): string {
  return JSON.stringify(
    failed.map((id) => ({ criterion: id, message: (run.messages[id] ?? "").slice(0, 300) })),
  );
}

/**
 * The validation record kept with a snapshot, both sealed locally and stored: the validator's own output
 * plus the attempts and the pinned run config. The run's own fields win over anything the validator returns.
 * Stage output appears as counts, hashes and status words only, and only when the stage ran, so a flag-off
 * record is unchanged.
 */
export function recordedValidation(
  validation: Record<string, unknown>,
  attempts: readonly Attempt[],
  runConfig: RunConfig,
  stages: {
    plan?: Plan;
    tests?: { schemaVersion: number; files: number; testIds: number; hash: string };
    criteria?: CriteriaReport;
    /** Hash of the user's clarification, so the record shows an answer shaped the run without storing it. */
    clarificationSha256?: string;
    /** Versions, check outcomes, time and cost of the run; see runRecord. */
    run?: ReturnType<typeof runRecord>;
  } = {},
) {
  const recorded: Record<string, unknown> = { ...validation, attempts, runConfig };

  // Only the run itself may claim a stage ran.
  delete recorded.plan;
  delete recorded.tests;
  delete recorded.criteria;
  delete recorded.clarification;
  delete recorded.run;

  if (stages.plan) {
    recorded.plan = planSummary(stages.plan);
  }

  if (stages.tests) {
    recorded.tests = stages.tests;
  }

  if (stages.criteria) {
    recorded.criteria = stages.criteria;
  }

  if (stages.clarificationSha256) {
    recorded.clarification = { sha256: stages.clarificationSha256 };
  }

  if (stages.run) {
    recorded.run = stages.run;
  }

  return recorded;
}

/**
 * What a finished run keeps about itself, next to the snapshot: which prompt and config produced it, which
 * plan it followed, what each check said, how long it took and what it cost. Hashes, counts, fixed words and
 * numbers only: no request text, source, plan text or credentials can get in here.
 */
export function runRecord(input: {
  runConfig: RunConfig;
  plan?: Plan;
  attempts: readonly Attempt[];
  metrics: ReturnType<RunMetrics["summary"]>;
  runtimeManifestHash: string | null;
  packShown: boolean;
  ponytail?: { commit: string; sha256: string } | null;
}) {
  // Check outcomes per stage: how often each failed before the run passed.
  const failures: Record<string, number> = {};

  for (const attempt of input.attempts) {
    if (attempt.failure) {
      failures[attempt.stage] = (failures[attempt.stage] ?? 0) + 1;
    }
  }

  return {
    schemaVersion: 1 as const,
    configHash: input.runConfig.configHash,
    promptVersion: input.runConfig.promptVersion,
    promptHash: input.runConfig.promptHash,
    stages: input.runConfig.stages,
    planId: input.plan ? sha256(JSON.stringify(input.plan)) : null,
    runtimeManifestHash: input.runtimeManifestHash,
    capabilityPack: input.packShown,
    ponytail: input.ponytail ?? null,
    checks: { attempts: input.attempts.length, failures },
    usage: input.metrics,
  };
}

export class RepairableValidationError extends Error {}
