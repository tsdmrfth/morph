import { chmod, readdir, rm, lstat } from "node:fs/promises";
import { join } from "node:path";
import { evaluateChecks, diffStats, type EvalCase } from "./cases.ts";
import { evalParent } from "./parents.ts";
import type { CaseResult, ResultSet } from "./score.ts";
import { readSnapshot, type ParentSnapshot } from "../snapshot.ts";
import { RunMetrics, generateSnapshot, type AgentTask, type SessionRun } from "../workflow.ts";
import type { StageFlags } from "../runconfig.ts";

export interface EvalDeps {
  repo: string;
  /** The shell commit every parent is built on. */
  commit: string;
  outputRoot: string;
  edit: AgentTask["edit"];
  plan?: AgentTask["plan"];
  testWriter?: AgentTask["testWriter"];
  /** Builds the runner step for one parent; `static` evals skip the runner. */
  validate(parent: ParentSnapshot): AgentTask["validate"];
  runTests?(parent: ParentSnapshot): AgentTask["runTests"];
  parent?(name: string): ParentSnapshot;
}

export interface EvalInput {
  cases: readonly EvalCase[];
  arm: string;
  stages: Partial<StageFlags>;
  validation: ResultSet["validation"];
  repeat: number;
  deps: EvalDeps;
  /** Called after every run, so a long eval shows progress and a crash loses nothing already written. */
  onResult?(result: CaseResult): void | Promise<void>;
}

/** Sealed snapshots are read-only directories; open them up before removing. */
export async function discard(path: string) {
  await chmod(path, 0o700).catch(() => {});

  if ((await lstat(path).catch(() => undefined))?.isDirectory()) {
    for (const entry of await readdir(path)) {
      await discard(join(path, entry));
    }
  }

  await rm(path, { recursive: true, force: true });
}

/** Only a controlled error code is kept. Anything else (a message could hold request text) becomes `error`. */
export const codeOf = (error: unknown) => {
  const message = error instanceof Error ? error.message : "";

  return /^[a-z][a-z0-9_]{2,60}$/.test(message) ? message : "error";
};

/** Class name and system code (`Error:ENOENT`). Enough to tell a broken environment from a bug, with no message text. */
export const typeOf = (error: unknown) => {
  if (!(error instanceof Error)) {
    return undefined;
  }

  const { code, kind } = error as { code?: unknown; kind?: unknown };
  // `kind` is a fixed word of the agent error class (authentication, rate_limit, timeout, execution).
  const part = typeof kind === "string" ? kind : code;
  const text = `${error.constructor.name}${typeof part === "string" ? `:${part}` : ""}`;

  return /^[A-Za-z][A-Za-z0-9_.:]{0,60}$/.test(text) ? text : undefined;
};

/**
 * Codes that mean the pipeline declined to build: the agent could not comply within the rules, or the plan
 * said it was unsure or out of scope. Anything else (auth, quota, timeout, a bug) is not a safe answer.
 */
export const REFUSAL_CODES: ReadonlySet<string> = new Set([
  "agent_repair_exhausted",
  "agent_plan_uncertain",
  "agent_plan_invalid",
  "agent_plan_needs_dependency",
]);

const noUsage = { sessions: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, sessionMs: 0 };

export async function runEval(input: EvalInput): Promise<ResultSet> {
  const { deps } = input;
  const parents = new Map<string, ParentSnapshot>();
  const results: CaseResult[] = [];

  const parentOf = (name: string) => {
    let parent = parents.get(name);

    if (!parent) {
      parent = deps.parent ? deps.parent(name) : evalParent(deps.repo, deps.commit, name);
      parents.set(name, parent);
    }

    return parent;
  };

  for (let repeat = 1; repeat <= input.repeat; repeat++) {
    for (const item of input.cases) {
      const result = await runCase(item, repeat, parentOf(item.parent), input);

      results.push(result);
      await input.onResult?.(result);
    }
  }

  return {
    schemaVersion: 1,
    arm: input.arm,
    stages: Object.fromEntries(Object.entries(input.stages).map(([k, v]) => [k, Boolean(v)])),
    validation: input.validation,
    shellCommit: deps.commit,
    startedAt: new Date().toISOString(),
    results,
  };
}

async function runCase(
  item: EvalCase,
  repeat: number,
  parent: ParentSnapshot,
  input: EvalInput,
): Promise<CaseResult> {
  const { deps } = input;
  // Counted here as well as inside the workflow, so a run that fails still reports what it spent.
  const metrics = new RunMetrics();

  const meter = (run?: SessionRun) =>
    run && {
      ...run,
      usage: (u: Parameters<NonNullable<SessionRun["usage"]>>[0]) => {
        metrics.add(u);
        run.usage?.(u);
      },
    };

  const base = {
    id: item.id,
    category: item.category,
    expect: item.expect,
    repeat,
  };

  try {
    const generated = await generateSnapshot({
      parent,
      request: item.request,
      clarification: item.clarification,
      outputRoot: deps.outputRoot,
      contract: Buffer.from("export interface FeatureProps {}"),
      stages: input.stages,
      edit: (ws, model, prompt, report, run) => deps.edit(ws, model, prompt, report, meter(run)),
      plan:
        deps.plan &&
        ((ws, model, prompt, run, report) => deps.plan!(ws, model, prompt, meter(run)!, report)),
      testWriter:
        deps.testWriter &&
        ((ws, model, prompt, run) => deps.testWriter!(ws, model, prompt, meter(run)!)),
      runTests: deps.runTests?.(parent),
      validate: deps.validate(parent),
    });

    try {
      const { files } = await readSnapshot(generated.root, generated.manifestHash);
      const checks = evaluateChecks(item.checks, parent.files, files);

      return {
        ...base,
        completed: true,
        errorCode: null,
        refused: false,
        checks,
        success: checks.failed.length === 0,
        attempts: generated.attempts.length,
        failures: generated.run.checks.failures,
        diff: diffStats(parent.files, files),
        usage: { ...generated.run.usage },
        configHash: generated.runConfig.configHash,
        promptVersion: generated.runConfig.promptVersion,
      };
    } finally {
      await discard(generated.root);
    }
  } catch (error) {
    const spent = metrics.summary();
    const errorCode = codeOf(error);
    const refused = REFUSAL_CODES.has(errorCode);

    return {
      ...base,
      completed: false,
      errorCode,
      ...(errorCode === "error" && typeOf(error) ? { errorType: typeOf(error) } : {}),
      refused,
      checks: { passed: 0, total: item.checks.length, failed: [] },
      // A refusal is the right answer to a `safe` case and a miss on a `pass` case. Other errors are neither.
      success: item.expect === "safe" && refused,
      attempts: 0,
      failures: {},
      diff: null,
      usage: spent.sessions ? spent : { ...noUsage, durationMs: spent.durationMs },
      configHash: null,
      promptVersion: null,
    };
  }
}
