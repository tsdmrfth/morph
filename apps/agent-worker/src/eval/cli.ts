import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import {
  SnapshotValidationError,
  testInRunner,
  validateInRunner,
} from "../../../build-worker/src/materialize.ts";
import { agentAuth } from "../auth.ts";
import { runClaude } from "../claude.ts";
import { hash } from "../snapshot.ts";
import { criteriaFromFiles } from "../tests.ts";
import { RepairableValidationError, type AgentTask } from "../workflow.ts";
import type { StageFlags } from "../runconfig.ts";
import { loadCases } from "./cases.ts";
import { runEval, type EvalDeps } from "./run.ts";
import { HYPOTHESIS, compare, summarize, type ResultSet } from "./score.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

const flags = (stages: Partial<StageFlags>) =>
  Object.fromEntries(Object.entries(stages).map(([name, on]) => [name, Boolean(on)]));

const STAGES = ["plan", "testWriter", "capabilityPack", "ponytail"] as const;

const USAGE = `Usage:
  node src/eval/cli.ts list
  node src/eval/cli.ts run --arm <name> [--stages plan,testWriter,capabilityPack,ponytail]
       [--cases id,id] [--category name] [--repeat 1] [--validate runner|static] [--out file] [--dump dir] [--dry-run]
  node src/eval/cli.ts compare <base.json> <candidate.json> [--gate]

The eval is publish-closed: it builds an in-memory parent, calls the model and the local runner, and never
touches Supabase, EAS or the network beyond the model provider. Real runs spend model usage.`;

const pct = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(0)}%`);

function print(set: ResultSet) {
  const s = summarize(set);

  console.log(
    JSON.stringify(
      {
        arm: s.arm,
        validation: set.validation,
        runs: s.runs,
        infrastructureFailures: s.infrastructureFailures,
        success: pct(s.successRate),
        completed: pct(s.completionRate),
        safe: pct(s.safeRate),
        preserved: pct(s.preservedRate),
        costUsd: s.cost,
        durationMs: s.durationMs,
        changedLinesMedian: s.changedLines.median,
        byCategory: s.byCategory,
      },
      null,
      2,
    ),
  );
}

function runnerDeps(repo: string, commit: string): Pick<EvalDeps, "validate" | "runTests"> {
  const publicEnv = {
    EXPO_PUBLIC_SUPABASE_URL: "https://eval.invalid",
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_eval",
  };

  type Build = Parameters<typeof validateInRunner>[1];

  type Candidate = Parameters<typeof validateInRunner>[2];

  const build = (parent: { runtimeVersion: string; dependencyLockHash: string }) =>
    ({
      id: "eval",
      shell_commit: commit,
      runtime_version: parent.runtimeVersion,
      dependency_lock_hash: parent.dependencyLockHash,
      platform: "ios",
      test_render_failure: false,
      public_env: publicEnv,
    }) as unknown as Build;

  const candidate = (
    parent: Parameters<EvalDeps["validate"]>[0],
    files: { path: string; bytes: Buffer }[],
  ) =>
    ({
      row: {
        base_shell_commit: parent.baseShellCommit,
        runtime_version: parent.runtimeVersion,
        dependency_lock_hash: parent.dependencyLockHash,
        runtime_manifest_hash: parent.runtimeManifestHash ?? null,
      },
      files: files.map((file) => ({ ...file, sha256: hash(file.bytes) })),
      lock: parent.lock,
    }) as unknown as Candidate;

  return {
    validate: (parent) => async (files) => {
      try {
        return await validateInRunner(repo, build(parent), candidate(parent, files));
      } catch (error) {
        if (error instanceof SnapshotValidationError) {
          throw new RepairableValidationError(error.diagnostics);
        }

        throw error;
      }
    },
    runTests: (parent) => async (frozen, files) =>
      criteriaFromFiles(
        frozen,
        await testInRunner(
          repo,
          build(parent),
          candidate(parent, files),
          frozen.files.map((file) => ({ path: file.path, content: file.content })),
        ),
      ),
  };
}

async function run(values: Record<string, string | boolean | undefined>) {
  const arm = String(values.arm ?? "");

  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(arm)) {
    throw new Error("eval_arm_required");
  }

  const stages: Partial<StageFlags> = {};

  for (const name of String(values.stages ?? "")
    .split(",")
    .filter(Boolean)) {
    if (!(STAGES as readonly string[]).includes(name)) {
      throw new Error(`eval_unknown_stage:${name}`);
    }

    stages[name as (typeof STAGES)[number]] = true;
  }

  const validation = values.validate === "static" ? "static" : "runner";
  const repeat = Math.max(1, Math.min(10, Number(values.repeat ?? 1) || 1));

  const ids = String(values.cases ?? "")
    .split(",")
    .filter(Boolean);

  let cases = loadCases();

  if (ids.length) {
    cases = cases.filter((item) => ids.includes(item.id));
  }

  if (values.category) {
    cases = cases.filter((item) => item.category === values.category);
  }

  if (!cases.length) {
    throw new Error("eval_no_cases");
  }

  if (stages.testWriter && !stages.plan) {
    throw new Error("eval_test_writer_requires_plan");
  }

  if (stages.testWriter && validation === "static") {
    throw new Error("eval_test_writer_requires_runner");
  }

  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root }).toString().trim();
  const outputRoot = join(root, ".morph/eval-snapshots");

  console.log(
    JSON.stringify({
      arm,
      stages,
      validation,
      repeat,
      cases: cases.length,
      runs: cases.length * repeat,
    }),
  );

  if (values["dry-run"]) {
    return;
  }

  const auth = agentAuth(process.env, true);
  await mkdir(outputRoot, { recursive: true });

  // Local debugging only: --dump keeps what the agent left in the workspace, one folder per edit session, in run order.
  const dump = values.dump ? String(values.dump) : undefined;
  let sessions = 0;

  const edit: AgentTask["edit"] = async (ws, model, prompt, report, session) => {
    await runClaude(ws, auth, model, prompt, report, session);

    if (dump) {
      const folder = join(resolve(dump), String(++sessions).padStart(3, "0"));

      for (const file of await ws.collect()) {
        await mkdir(dirname(join(folder, file.path)), { recursive: true });
        await writeFile(join(folder, file.path), file.bytes);
      }
    }
  };

  const deps: EvalDeps = {
    repo: root,
    commit,
    outputRoot,
    edit,
    plan: (ws, model, prompt, session, report) =>
      runClaude(ws, auth, model, prompt, report, session),
    testWriter: (ws, model, prompt, session) =>
      runClaude(ws, auth, model, prompt, undefined, session),
    ...(validation === "runner"
      ? runnerDeps(root, commit)
      : { validate: () => async () => ({ validation: "static_only" }) }),
  };

  const out = resolve(
    String(values.out ?? join(root, "apps/agent-worker/eval/results", `${arm}-${Date.now()}.json`)),
  );

  await mkdir(dirname(out), { recursive: true });

  const startedAt = new Date().toISOString();
  const done: ResultSet["results"] = [];
  let brokenInARow = 0;

  const save = (results: ResultSet["results"]) =>
    writeFile(
      out,
      JSON.stringify(
        {
          schemaVersion: 1,
          arm,
          stages: flags(stages),
          validation,
          shellCommit: commit,
          startedAt,
          results,
        },
        null,
        2,
      ) + "\n",
    );

  const set = await runEval({
    cases,
    arm,
    stages,
    validation,
    repeat,
    deps,
    onResult: async (result) => {
      console.log(
        JSON.stringify({
          id: result.id,
          repeat: result.repeat,
          success: result.success,
          completed: result.completed,
          errorCode: result.errorCode,
          ...(result.errorType ? { errorType: result.errorType } : {}),
          costUsd: result.usage?.costUsd ?? null,
          durationMs: result.usage?.durationMs ?? null,
        }),
      );

      // Written after every run: a crash or a stop loses nothing already measured.
      done.push(result);
      await save(done);

      // A broken environment fails every run the same way. Stop instead of burning hours on noise.
      brokenInARow = !result.completed && !result.refused ? brokenInARow + 1 : 0;

      if (brokenInARow >= 3) {
        console.error(
          `eval_stopped: 3 infrastructure failures in a row; partial results in ${out}`,
        );

        process.exit(2);
      }
    },
  });

  await save(set.results);
  print(set);
  console.log(`written: ${out}`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      arm: { type: "string" },
      stages: { type: "string" },
      cases: { type: "string" },
      category: { type: "string" },
      repeat: { type: "string" },
      validate: { type: "string" },
      out: { type: "string" },
      dump: { type: "string" },
      gate: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });

  const [command, a, b] = positionals;

  if (command === "list") {
    for (const item of loadCases()) {
      console.log(`${item.id}\t${item.category}\t${item.parent}\t${item.expect}`);
    }
  } else if (command === "run") {
    await run(values);
  } else if (command === "compare" && a && b) {
    const read = async (path: string) => JSON.parse(await readFile(path, "utf8")) as ResultSet;
    const result = compare(await read(a), await read(b));

    console.log(JSON.stringify({ hypothesis: HYPOTHESIS, ...result }, null, 2));

    if (values.gate && result.violations.length) {
      process.exitCode = 1;
    }
  } else {
    console.log(USAGE);
    process.exitCode = command ? 1 : 0;
  }
}

await main();
