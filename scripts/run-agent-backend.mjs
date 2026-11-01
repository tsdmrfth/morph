// Trusted local operator. Publish requests are enabled only with MORPH_ALLOW_PUBLISH=1.
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { setTimeout } from "node:timers/promises";
import { localServerEnv, root } from "./run-build-worker.mjs";
import { materializeShell, preparePublisher } from "../apps/build-worker/src/materialize.ts";
import { eas, selectChannel } from "../apps/build-worker/src/eas.ts";
import { backendServer } from "../apps/backend-api/src/index.ts";
import { consumeAgentJob } from "../apps/agent-worker/src/consumer.ts";
import { processBuild } from "../apps/build-worker/src/worker.ts";
import { agentAuth } from "../apps/agent-worker/src/auth.ts";
import { runClaude } from "../apps/agent-worker/src/claude.ts";

const [command, flag] = process.argv.slice(2);
if (!["serve", "once", "poll"].includes(command) || (flag && flag !== "--local-subscription")) {
  throw new Error("usage:serve|once|poll [--local-subscription]");
}
const env = localServerEnv();
const auth = command === "serve" ? null : agentAuth(env, flag === "--local-subscription");
const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))("@supabase/supabase-js");
const client = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });
// Operator explicitly pins the trusted shell used to inspect EAS, never an agent output.
const commit = env.MORPH_HEAD_SHELL_COMMIT;
if (!/^[a-f0-9]{40}$/.test(commit ?? "")) throw new Error("MORPH_HEAD_SHELL_COMMIT_required");
const publisher = await materializeShell(root, commit);
try {
  await preparePublisher(publisher);
  const head = async (platform, runtime) => selectChannel(JSON.parse(await eas(join(publisher, "apps/shell"),
    ["channel:view", "production", "--json", "--non-interactive"])), platform, runtime);
  if (command === "serve") {
    const server = backendServer({ client, head, allowPublish: env.MORPH_ALLOW_PUBLISH === "1" });
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    server.listen(Number(env.PORT ?? 3000), "127.0.0.1");
    console.log(JSON.stringify({ event: "backend_listening", host: "127.0.0.1" }));
    await new Promise(resolve => {
      for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close(resolve));
    });
  } else {
    const options = { repo: root, outputRoot: join(root, ".morph/snapshots"), head,
      publicEnv: { EXPO_PUBLIC_SUPABASE_URL: env.SUPABASE_URL,
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY },
      edit: (workspace, model, prompt, report) => runClaude(workspace, auth, model, prompt, report),
    };
    const workerId = `agent-${randomUUID()}`;
    console.log(JSON.stringify({ event: "worker_ready", workerId }));
    do {
      try {
        // Log identifiers only; do not echo provider errors, diagnostics or request/source text.
        const output = await consumeAgentJob(client, workerId, options);
        if (output || command === "once") console.log(JSON.stringify(output ? { event: "agent_completed", jobId: output.jobId,
          requestId: output.requestId, snapshotId: output.snapshotId } : { event: "agent_idle" }));
        const claimed = await client.rpc("claim_build_job", { p_worker_id: workerId });
        if (claimed.error) throw new Error("build_claim_failed");
        if (claimed.data?.[0]) await processBuild(client, root, claimed.data[0], workerId);
      } catch {
        console.error(JSON.stringify({ event: "worker_cycle_failed" }));
        if (command === "once") throw new Error("worker_once_failed");
      }
      if (command === "poll") await setTimeout(1000);
    } while (command === "poll");
  }
} catch {
  console.error(JSON.stringify({ event: "agent_backend_failed" }));
  process.exitCode = 1;
} finally { await rm(publisher, { recursive: true, force: true }); }
