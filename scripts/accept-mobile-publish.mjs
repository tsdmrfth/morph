// Real HTTPS intake/events -> SDK -> isolated validation -> immutable child -> build -> EAS.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { localServerEnv, root } from "./run-build-worker.mjs";
import { agentAuth } from "../apps/agent-worker/src/auth.ts";
import { runClaude } from "../apps/agent-worker/src/claude.ts";
import { consumeAgentJob } from "../apps/agent-worker/src/consumer.ts";
import { processBuild } from "../apps/build-worker/src/worker.ts";
import { loadSnapshot } from "../apps/build-worker/src/snapshots.ts";

const env = localServerEnv();
const auth = agentAuth(env, true);
const api = new URL(env.MORPH_ACCEPTANCE_API);
assert.equal(api.protocol, "https:");
assert.equal(api.username + api.password + api.search + api.hash, "");

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const client = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const previous = JSON.parse(await readFile(join(root, "docs/agent-backend-evidence.json"), "utf8"));

const bootstrap = JSON.parse(
  await readFile(join(root, "docs/mobile-shell-bootstrap-evidence.json"), "utf8"),
);

const started = new Date().toISOString();
let token = env.MORPH_ACCEPTANCE_ACCESS_TOKEN;
let temporarySession = false;
let stopped = false;
let watcher;
let evidence;

try {
  if (!token && process.argv.includes("--local-owner-session")) {
    const owner = await client.auth.admin.getUserById(previous.manifest.userId);
    assert.ok(!owner.error && owner.data.user?.email, "owner_unavailable");

    const link = await client.auth.admin.generateLink({
      type: "magiclink",
      email: owner.data.user.email,
    });

    assert.ok(!link.error && link.data.user?.id === previous.manifest.userId, "owner_link_failed");

    const sessionClient = createClient(
      env.SUPABASE_URL,
      env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );

    const session = await sessionClient.auth.verifyOtp({
      type: "magiclink",
      token_hash: link.data.properties.hashed_token,
    });

    assert.ok(
      !session.error && session.data.user?.id === previous.manifest.userId && session.data.session,
      "owner_session_failed",
    );

    token = session.data.session.access_token;
    temporarySession = true;
  }

  assert.ok(token, "owner_token_required");

  const call = async (path, body) => {
    const response = await fetch(`${api.origin}${path}`, {
      method: body ? "POST" : "GET",
      signal: AbortSignal.timeout(60000),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    assert.ok(response.ok, `acceptance_http_${response.status}`);

    return response.json();
  };

  const head = async (platform, runtime) =>
    call(`/head?platform=${encodeURIComponent(platform)}&runtime=${encodeURIComponent(runtime)}`);

  const before = await head("ios", bootstrap.runtimeVersion);
  assert.equal(before.group, bootstrap.group);

  const { requestId } = await call("/requests", {
    request: "S0 ekranına sayaç ekle",
    platform: "ios",
    runtimeVersion: bootstrap.runtimeVersion,
    updateId: before.updateId,
    publish: true,
  });

  const events = [];
  let cursor = 0;
  let observedWhileRunning = false;

  const pull = async () => {
    const log = await call(`/requests/${requestId}/events?after=${cursor}`);

    if (log.events.length) {
      cursor = log.events.at(-1).id;
      events.push(...log.events);

      if (
        !stopped &&
        log.events.some(
          (event) => event.code.startsWith("tool_") || event.code === "runner_validation",
        )
      ) {
        observedWhileRunning = true;
      }

      for (const event of log.events) {
        console.log(JSON.stringify({ event: "live_log", requestId, code: event.code }));
      }
    }

    return log.events.length;
  };

  watcher = (async () => {
    let failures = 0;

    while (!stopped) {
      try {
        await pull();
        failures = 0;
      } catch {
        if (++failures > 5) {
          throw new Error("live_log_unavailable");
        }
      }

      await setTimeout(1000);
    }
  })();

  // Handle watcher rejection immediately; it is surfaced after the worker stops.
  let watcherError;

  watcher.catch(() => {
    watcherError = new Error("live_log_poll_failed");
  });

  const worker = `mobile-acceptance-${randomUUID()}`;

  const output = await consumeAgentJob(client, worker, {
    repo: root,
    outputRoot: join(root, ".morph/snapshots"),
    head,
    publicEnv: {
      EXPO_PUBLIC_SUPABASE_URL: env.SUPABASE_URL,
      EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY,
    },
    edit: (workspace, model, prompt, report) => runClaude(workspace, auth, model, prompt, report),
  });

  assert.equal(output?.requestId, requestId);
  const pending = await call(`/requests/${requestId}`);
  assert.equal(pending.status, "publishing");
  const claim = await client.rpc("claim_build_job", { p_worker_id: worker });

  assert.ok(
    !claim.error && claim.data?.[0]?.payload.buildId === pending.result_build_id,
    "build_claim_failed",
  );

  const update = await processBuild(client, root, claim.data[0], worker);
  const final = await call(`/requests/${requestId}`);
  assert.equal(final.status, "succeeded");
  assert.equal(final.result_snapshot_id, output.snapshotId);
  const after = await head("ios", bootstrap.runtimeVersion);
  assert.equal(after.group, update.group);
  assert.notEqual(after.group, before.group);
  stopped = true;
  await watcher;

  while ((await pull()) === 100) {
    /* read final pages */
  }

  if (watcherError) {
    throw watcherError;
  }

  for (const code of [
    "request_running",
    "agent_sonnet",
    "tool_read_file",
    "tool_write_file",
    "runner_validation",
    "request_publishing",
    "build_export",
    "eas_publish",
    "request_succeeded",
  ]) {
    assert.ok(
      events.some((event) => event.code === code),
      `missing_event:${code}`,
    );
  }

  assert.ok(observedWhileRunning);
  const snapshot = await loadSnapshot(client, output.snapshotId, previous.manifest.userId);
  assert.equal(snapshot.row.parent_snapshot_id, bootstrap.snapshotId);

  const published = await client
    .from("builds")
    .select("publication_result")
    .eq("id", pending.result_build_id)
    .single();

  assert.equal(published.error, null);

  evidence = {
    schemaVersion: 1,
    started,
    completed: new Date().toISOString(),
    node: process.versions.node,
    api: api.origin,
    shellCommit: bootstrap.shellCommit,
    ...output,
    buildId: pending.result_build_id,
    update,
    manifest: snapshot.manifest,
    publicationResult: published.data.publication_result,
    observedWhileRunning,
    events,
    temporaryOwnerSession: temporarySession,
    published: true,
    deployed: false,
    deviceAcceptance: false,
  };
} catch {
  console.error(JSON.stringify({ event: "mobile_acceptance_failed" }));
  process.exitCode = 1;
} finally {
  stopped = true;

  if (watcher) {
    await watcher.catch(() => {});
  }

  if (temporarySession) {
    const signedOut = await client.auth.admin.signOut(token, "local");

    if (signedOut.error) {
      console.error(JSON.stringify({ event: "test_session_cleanup_failed" }));
      process.exitCode = 1;
    }

    if (evidence) {
      evidence.temporaryOwnerSessionClosed = !signedOut.error;
    }
  }
}

if (evidence) {
  await writeFile(
    join(root, "docs/mobile-publish-evidence.json"),
    JSON.stringify(evidence, null, 2) + "\n",
  );

  console.log(
    JSON.stringify({
      requestId: evidence.requestId,
      snapshotId: evidence.snapshotId,
      update: evidence.update,
      published: true,
    }),
  );
}
