import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCases, type EvalCase } from "../src/eval/cases.ts";
import { discard, runEval, type EvalDeps } from "../src/eval/run.ts";
import type { Workspace } from "../src/workspace.ts";
import type { SessionRun } from "../src/workflow.ts";

export const repo = fileURLToPath(new URL("../../../", import.meta.url));

export const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim();

export const caseOf = (id: string): EvalCase => {
  const found = loadCases().find((item) => item.id === id);

  if (!found) {
    throw new Error(`no case ${id}`);
  }

  return found;
};

export const APP = "user-app/src/App.tsx";

/** What a scripted agent does with one request: write files, or throw. */
export type Script = (ws: Workspace) => Promise<void>;

export const usage = (run?: SessionRun) =>
  run?.usage?.({ costUsd: 0.01, inputTokens: 5, outputTokens: 3, durationMs: 7, turns: 1 });

/** Runs cases with a scripted agent in place of the model and static validation in place of the runner. */
export async function withEval<T>(
  script: Script,
  fn: (
    run: (
      cases: EvalCase[],
      over?: Partial<Parameters<typeof runEval>[0]>,
    ) => ReturnType<typeof runEval>,
    out: string,
  ) => Promise<T>,
) {
  const out = await mkdtemp(join(tmpdir(), "morph-eval-"));

  const deps: EvalDeps = {
    repo,
    commit,
    outputRoot: out,
    edit: async (ws, _model, _prompt, _report, run) => {
      usage(run);
      await script(ws);
    },
    validate: () => async () => ({ validation: "static_only" }),
  };

  try {
    return await fn(
      (cases, over = {}) =>
        runEval({ cases, arm: "test", stages: {}, validation: "static", repeat: 1, deps, ...over }),
      out,
    );
  } finally {
    await discard(out);
    await rm(out, { recursive: true, force: true });
  }
}

export const leftovers = (out: string) => readdir(out);
