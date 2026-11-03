// Explicit EAS bootstrap of committed mobile shell, preserving all previous S0 inputs.
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { localServerEnv, root } from "./run-build-worker.mjs";
import { prepareS0 } from "./prepare-s0.mjs";
import { storeS0 } from "../apps/build-worker/src/snapshots.ts";
import { processBuild } from "../apps/build-worker/src/worker.ts";

const env = localServerEnv();

const { createClient } = createRequire(new URL("../packages/db/package.json", import.meta.url))(
  "@supabase/supabase-js",
);

const client = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const previous = JSON.parse(await readFile(join(root, "docs/agent-backend-evidence.json"), "utf8"));
const inventory = prepareS0(process.argv[2]);
const snapshot = await storeS0(client, root, inventory, previous.manifest.userId);

const enqueued = await client.rpc("enqueue_build", {
  p_snapshot_id: snapshot.id,
  p_expected_group_id: previous.easGroupUnchanged,
  p_platform: "ios",
  p_public_env: {
    EXPO_PUBLIC_SUPABASE_URL: env.SUPABASE_URL,
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY,
  },
});

if (enqueued.error) {
  throw new Error("bootstrap_enqueue_failed");
}

const worker = `mobile-bootstrap-${randomUUID()}`;
const claim = await client.rpc("claim_build_job", { p_worker_id: worker });

if (claim.error || claim.data?.[0]?.payload.buildId !== enqueued.data) {
  throw new Error("bootstrap_claim_failed");
}

const update = await processBuild(client, root, claim.data[0], worker);

const evidence = {
  completed: new Date().toISOString(),
  shellCommit: inventory.shellCommit,
  runtimeVersion: inventory.runtimeVersion,
  dependencyLockHash: inventory.dependencyLockHash,
  snapshotId: snapshot.id,
  buildId: enqueued.data,
  ...update,
  published: true,
  deployed: false,
};

await writeFile(
  join(root, "docs/mobile-shell-bootstrap-evidence.json"),
  JSON.stringify(evidence, null, 2) + "\n",
);

console.log(JSON.stringify(evidence));
