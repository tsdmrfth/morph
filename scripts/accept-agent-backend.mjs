// Explicit hosted validation-only acceptance. Does not enqueue a build or publish.
// Uses an operator token or an explicit temporary owner session; never prints credentials.
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { localServerEnv, root } from "./run-build-worker.mjs";
import { backendHandler } from "../apps/backend-api/src/index.ts";
import { consumeAgentJob } from "../apps/agent-worker/src/consumer.ts";
import { agentAuth } from "../apps/agent-worker/src/auth.ts";
import { runClaude } from "../apps/agent-worker/src/claude.ts";
import { materializeShell, preparePublisher } from "../apps/build-worker/src/materialize.ts";
import { eas, selectChannel } from "../apps/build-worker/src/eas.ts";
import { loadSnapshot } from "../apps/build-worker/src/snapshots.ts";
import { runnerImage } from "../apps/build-worker/src/runner.ts";

const env = localServerEnv();
const auth = agentAuth(env, true); // This script is an explicit personal local acceptance.
let token = env.MORPH_ACCEPTANCE_ACCESS_TOKEN;
let temporarySession = false;
await runnerImage();
const started = new Date().toISOString();

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const client = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const baseline = JSON.parse(
  await readFile(join(root, "docs/agent-snapshot-evidence.json"), "utf8"),
);

const parentId = baseline.parentSnapshotId;
const parentRow = await client.from("app_snapshots").select("*").eq("id", parentId).single();

if (parentRow.error || !parentRow.data) {
  throw new Error("parent_unavailable");
}

let publisher;

try {
  if (!token && process.argv.includes("--local-owner-session")) {
    const owner = await client.auth.admin.getUserById(parentRow.data.user_id);

    if (owner.error || !owner.data.user?.email) {
      throw new Error("owner_email_unavailable");
    }

    // Generates a link in memory; no email is sent and no password is changed.
    const link = await client.auth.admin.generateLink({
      type: "magiclink",
      email: owner.data.user.email,
    });

    if (link.error || link.data.user?.id !== parentRow.data.user_id) {
      throw new Error("owner_link_failed");
    }

    const sessionClient = createClient(
      env.SUPABASE_URL,
      env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY,
      { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
    );

    const session = await sessionClient.auth.verifyOtp({
      type: "magiclink",
      token_hash: link.data.properties.hashed_token,
    });

    if (
      session.error ||
      session.data.user?.id !== parentRow.data.user_id ||
      !session.data.session
    ) {
      throw new Error("owner_session_failed");
    }

    token = session.data.session.access_token;
    temporarySession = true;
  }

  if (!token) {
    throw new Error("MORPH_ACCEPTANCE_ACCESS_TOKEN_required");
  }

  const user = await client.auth.getUser(token);

  if (user.error || user.data.user?.id !== parentRow.data.user_id) {
    throw new Error("parent_owner_session_required");
  }

  publisher = await materializeShell(root, parentRow.data.base_shell_commit);
  await preparePublisher(publisher);

  const head = async (platform, runtime) =>
    selectChannel(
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

  const target = await head("ios", parentRow.data.runtime_version);

  const mapped = await client
    .from("builds")
    .select("snapshot_id")
    .eq("eas_update_group_id", target.group)
    .single();

  if (mapped.error || mapped.data?.snapshot_id !== parentId) {
    throw new Error("unexpected_acceptance_base");
  }

  const handler = backendHandler({ client, head });

  const intake = await handler(
    new Request("http://localhost/requests", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        request: "S0 ekranına sayaç ekle",
        updateGroupId: target.group,
        runtimeVersion: parentRow.data.runtime_version,
        platform: "ios",
      }),
    }),
  );

  assert.equal(intake.status, 202, "acceptance_intake_failed");
  const { requestId } = await intake.json();

  const output = await consumeAgentJob(client, "local-backend-acceptance", {
    repo: root,
    outputRoot: join(root, ".morph/snapshots"),
    head,
    publicEnv: {
      EXPO_PUBLIC_SUPABASE_URL: env.SUPABASE_URL,
      EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY,
    },
    edit: (workspace, model, prompt) => runClaude(workspace, auth, model, prompt),
  });

  assert.equal(output?.requestId, requestId);
  const snapshot = await loadSnapshot(client, output.snapshotId, user.data.user.id);
  assert.equal(snapshot.row.parent_snapshot_id, parentId);

  const polled = await handler(
    new Request(`http://localhost/requests/${requestId}`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
  );

  const state = await polled.json();
  assert.equal(state.status, "succeeded");
  assert.equal(state.result_snapshot_id, output.snapshotId);
  const after = await head("ios", parentRow.data.runtime_version);
  assert.equal(after.group, target.group);

  const evidence = {
    schemaVersion: 1,
    started,
    completed: new Date().toISOString(),
    node: process.versions.node,
    authMode: auth.mode,
    temporaryOwnerSession: temporarySession,
    ...output,
    easGroupUnchanged: target.group,
    manifest: snapshot.manifest,
    hostedWrites: true,
    published: false,
    deployed: false,
  };

  await writeFile(
    join(root, "docs/agent-backend-evidence.json"),
    JSON.stringify(evidence, null, 2) + "\n",
  );

  console.log(JSON.stringify({ requestId, snapshotId: output.snapshotId, published: false }));
} catch {
  console.error(JSON.stringify({ event: "backend_acceptance_failed" }));
  process.exitCode = 1;
} finally {
  if (publisher) {
    await rm(publisher, { recursive: true, force: true });
  }

  if (temporarySession) {
    const signedOut = await client.auth.admin.signOut(token, "local");

    if (signedOut.error) {
      console.error(JSON.stringify({ event: "acceptance_session_cleanup_failed" }));
      process.exitCode = 1;
    }
  }
}
