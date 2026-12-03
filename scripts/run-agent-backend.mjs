// Trusted local operator. Publish requests are enabled only with MORPH_ALLOW_PUBLISH=1.
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { setTimeout } from "node:timers/promises";
import { localServerEnv, root } from "./run-build-worker.mjs";
import {
  materializeShell,
  preparePublisher,
  warmRunnerSeed,
} from "../apps/build-worker/src/materialize.ts";
import { BOOTSTRAP_GROUP, eas, selectChannel } from "../apps/build-worker/src/eas.ts";
import { backendServer } from "../apps/backend-api/src/index.ts";
import { consumeAgentJob } from "../apps/agent-worker/src/consumer.ts";
import { processBuild } from "../apps/build-worker/src/worker.ts";
import { agentAuth } from "../apps/agent-worker/src/auth.ts";
import { runClaude } from "../apps/agent-worker/src/claude.ts";
import {
  configureWorkLogs,
  trace,
  traceSpan,
  safeErrorChain,
  withTrace,
} from "../apps/build-worker/src/trace.ts";

const [command, flag] = process.argv.slice(2);

function clarifyTtl(value) {
  const seconds = Number(value);

  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 7200) {
    throw new Error("MORPH_CLARIFY_TTL_SECONDS_invalid");
  }

  return seconds;
}

if (!["serve", "once", "poll"].includes(command) || (flag && flag !== "--local-subscription")) {
  throw new Error("usage:serve|once|poll [--local-subscription]");
}

configureWorkLogs(join(root, ".morph/logs"));
trace("backend_starting", { operation: command });
const env = await traceSpan("backend_environment", {}, async () => localServerEnv());

const auth =
  command === "serve"
    ? null
    : await traceSpan("agent_auth", {}, async () =>
        agentAuth(env, flag === "--local-subscription"),
      );

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const client = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

// Operator explicitly pins the trusted shell used to inspect EAS, never an agent output.
const commit = env.MORPH_HEAD_SHELL_COMMIT;

if (!/^[a-f0-9]{40}$/.test(commit ?? "")) {
  throw new Error("MORPH_HEAD_SHELL_COMMIT_required");
}

// Not awaited: dependencies for the pinned shell are installed in the background so the first request finds them.
if (command !== "serve") {
  warmRunnerSeed(root, commit).catch((error) =>
    trace("runner_seed_warm_failed", { errors: safeErrorChain(error) }),
  );
}

const publisher = await materializeShell(root, commit);

try {
  await traceSpan("publisher_install", {}, () => preparePublisher(publisher));

  const head = async (platform, runtime) =>
    traceSpan("eas_head", {}, async () => {
      const current = selectChannel(
        JSON.parse(
          await eas(join(publisher, "apps/shell"), [
            "channel:view",
            "production",
            "--json",
            "--non-interactive",
          ]),
        ),
        platform,
        runtime,
      );

      // Bootstrap is an operator-only publish path; requests need a real head.
      if (current.group === BOOTSTRAP_GROUP) {
        throw new Error("compatible_group_missing");
      }

      return current;
    });

  if (command === "serve") {
    const server = backendServer({
      client,
      head,
      allowPublish: env.MORPH_ALLOW_PUBLISH === "1",
      allowClarify: env.MORPH_ALLOW_CLARIFY === "1",
    });

    // Must outlast the EAS channel:view call made while handling /requests.
    server.requestTimeout = 90000;
    server.headersTimeout = 10000;
    server.listen(Number(env.PORT ?? 3000), "127.0.0.1");
    trace("backend_listening");
    console.log(JSON.stringify({ event: "backend_listening", host: "127.0.0.1" }));

    await new Promise((resolve) => {
      for (const signal of ["SIGINT", "SIGTERM"]) {
        process.once(signal, () => server.close(resolve));
      }
    });
  } else {
    let stopping = false;

    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => {
        stopping = true;
        trace("worker_stop_requested");
      });
    }

    const options = {
      repo: root,
      outputRoot: join(root, ".morph/snapshots"),
      head,
      publicEnv: {
        EXPO_PUBLIC_SUPABASE_URL: env.SUPABASE_URL,
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY,
      },
      edit: (workspace, model, prompt, report, run) =>
        runClaude(workspace, auth, model, prompt, report, run),
      // Plan stage ships dark: MORPH_AGENT_PLAN_STAGE=1 turns it on; each job pins it in its run config.
      plan: (workspace, model, prompt, run, report) =>
        runClaude(workspace, auth, model, prompt, report, run),
      // Test writer ships dark too. It needs the plan stage (the job fails closed without it).
      testWriter: (workspace, model, prompt, run) =>
        runClaude(workspace, auth, model, prompt, undefined, run),
      // Frozen tests run in the isolated runner. The runner image must be rebuilt to include the test phase.
      runnerTests: true,
      // A paused request blocks the single pipeline channel; MORPH_CLARIFY_TTL_SECONDS shortens the wait (60 to 7200).
      ...(env.MORPH_CLARIFY_TTL_SECONDS
        ? { clarificationTtlSeconds: clarifyTtl(env.MORPH_CLARIFY_TTL_SECONDS) }
        : {}),
      stages: {
        plan: env.MORPH_AGENT_PLAN_STAGE === "1",
        testWriter: env.MORPH_AGENT_TEST_WRITER === "1",
        // Shows the agent the read-only capability pack. Import and native policy is enforced either way.
        capabilityPack: env.MORPH_AGENT_CAPABILITY_PACK === "1",
        // Adds the pinned Ponytail skill (apps/agent-worker/vendor/ponytail) to the coding prompt.
        ponytail: env.MORPH_AGENT_PONYTAIL === "1",
      },
    };

    const workerId = `agent-${randomUUID()}`;
    trace("worker_ready", { workerId });
    console.log(JSON.stringify({ event: "worker_ready", workerId }));
    do {
      try {
        // Log identifiers only; do not echo provider errors, diagnostics or request/source text.
        const output = await withTrace({ workerId }, () =>
          consumeAgentJob(client, workerId, options),
        );

        if (output || command === "once") {
          console.log(
            JSON.stringify(
              output
                ? output.awaitingUser
                  ? {
                      event: "agent_awaiting_user",
                      jobId: output.jobId,
                      requestId: output.requestId,
                    }
                  : {
                      event: "agent_completed",
                      jobId: output.jobId,
                      requestId: output.requestId,
                      snapshotId: output.snapshotId,
                    }
                : { event: "agent_idle" },
            ),
          );
        }

        const claimed = await client.rpc("claim_build_job", { p_worker_id: workerId });

        if (claimed.error) {
          throw new Error("build_claim_failed");
        }

        if (claimed.data?.[0]) {
          await processBuild(client, root, claimed.data[0], workerId);
        }
      } catch (error) {
        trace("worker_cycle_failed", { workerId, errors: safeErrorChain(error) });
        console.error(JSON.stringify({ event: "worker_cycle_failed" }));

        if (command === "once") {
          throw new Error("worker_once_failed");
        }
      }

      if (command === "poll" && !stopping) {
        await setTimeout(1000);
      }
    } while (command === "poll" && !stopping);

    trace("worker_stopped", { workerId });
  }
} catch (error) {
  trace("agent_backend_failed", { errors: safeErrorChain(error) });
  console.error(JSON.stringify({ event: "agent_backend_failed" }));
  process.exitCode = 1;
} finally {
  await rm(publisher, { recursive: true, force: true });
}
