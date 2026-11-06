import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { assert, buildEnv, json, publicEnv, result, run, serviceClient, uuid } from "./common.ts";
import { storeS0, loadSnapshot, type Inventory } from "./snapshots.ts";
import { materializeShell, prepareExport, preparePublisher } from "./materialize.ts";
import { abandon, poll, reconcile } from "./worker.ts";
import { configureWorkLogs, trace } from "./trace.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const repo = resolve(process.env.MORPH_REPO || root);
const [command, ...args] = process.argv.slice(2);
configureWorkLogs(resolve(repo, ".morph/logs"));
trace("build_worker_starting", { operation: command });
assert(process.versions.node === "24.22.2", "node_24.22.2_required");
const client = serviceClient();

switch (command) {
  case "s0": {
    assert(args.length === 2, "usage:s0_<commit>_<user-id>");

    const inventory = JSON.parse(
      await run(process.execPath, [resolve(root, "scripts/prepare-s0.mjs"), args[0]!], {
        cwd: repo,
        env: { ...buildEnv(), MORPH_REPO: repo },
      }),
    ) as Inventory;

    const snapshot = await storeS0(client, repo, inventory, uuid(args[1]!));

    console.log(
      JSON.stringify({
        snapshotId: snapshot.id,
        shellCommit: snapshot.base_shell_commit,
        sourceManifestHash: snapshot.source_manifest_hash,
        dependencyLockHash: snapshot.dependency_lock_hash,
      }),
    );

    break;
  }

  case "enqueue": {
    assert(
      args.length === 2 || (args.length === 3 && args[2] === "--test-render-failure"),
      "usage:enqueue_<snapshot-id>_<expected-group>_[--test-render-failure]",
    );

    const env = publicEnv({
      EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL,
      EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
        process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
        process.env.SUPABASE_PUBLISHABLE_KEY ||
        process.env.SUPABASE_ANON_KEY,
    });

    console.log(
      JSON.stringify({
        buildId: result(
          await client.rpc("enqueue_build", {
            p_snapshot_id: uuid(args[0]!),
            p_expected_group_id: uuid(args[1]!),
            p_test_render_failure: args.length === 3,
            p_public_env: json(env),
          }),
        ),
      }),
    );

    break;
  }

  case "republish": {
    assert(args.length === 2, "usage:republish_<source-build-id>_<expected-group>");

    const source = result(
      await client.from("builds").select("*").eq("id", uuid(args[0]!)).single(),
    );

    assert(source, "source_build_missing");

    console.log(
      JSON.stringify({
        buildId: result(
          await client.rpc("enqueue_build", {
            p_snapshot_id: source.snapshot_id,
            p_source_build_id: source.id,
            p_expected_group_id: uuid(args[1]!),
            p_platform: source.platform,
          }),
        ),
      }),
    );

    break;
  }

  case "check": {
    assert(args.length === 1, "usage:check_<build-id>");
    const build = result(await client.from("builds").select("*").eq("id", uuid(args[0]!)).single());
    assert(build, "build_missing");
    const snapshot = await loadSnapshot(client, build.snapshot_id, build.user_id);
    const exported = await prepareExport(repo, build, snapshot);

    try {
      console.log(
        JSON.stringify({
          buildId: build.id,
          files: exported.artifacts.length,
          nativeManifestHash: exported.nativeManifestHash,
          bytes: exported.artifacts.reduce((sum, file) => sum + file.bytes, 0),
        }),
      );
    } finally {
      await rm(exported.root, { recursive: true, force: true });
    }

    break;
  }

  case "poll":
  case "once":
    await poll(
      client,
      repo,
      process.env.MORPH_WORKER_ID || `build-${randomUUID()}`,
      command === "once",
    );

    break;
  case "reconcile": {
    assert(args.length === 2, "usage:reconcile_<build-id>_<eas-group>");

    const build = result(
      await client.from("builds").select("shell_commit").eq("id", uuid(args[0]!)).single(),
    );

    assert(build, "build_missing");
    const publisher = await materializeShell(repo, build.shell_commit);

    try {
      await preparePublisher(publisher);

      console.log(
        JSON.stringify(
          await reconcile(client, resolve(publisher, "apps/shell"), uuid(args[0]!), uuid(args[1]!)),
        ),
      );
    } finally {
      await rm(publisher, { recursive: true, force: true });
    }

    break;
  }

  case "abandon": {
    assert(args.length === 1, "usage:abandon_<build-id>");

    const build = result(
      await client.from("builds").select("shell_commit").eq("id", uuid(args[0]!)).single(),
    );

    assert(build, "build_missing");
    const publisher = await materializeShell(repo, build.shell_commit);

    try {
      await preparePublisher(publisher);
      await abandon(client, resolve(publisher, "apps/shell"), uuid(args[0]!));
      console.log(JSON.stringify({ buildId: args[0], abandoned: true }));
    } finally {
      await rm(publisher, { recursive: true, force: true });
    }

    break;
  }

  case "expire": {
    assert(args.length <= 1, "usage:expire_[lease-seconds]");

    console.log(
      JSON.stringify({
        expired: result(
          await client.rpc("expire_stale_jobs", {
            ...(args[0] ? { p_lease_seconds: Number(args[0]) } : {}),
          }),
        ),
      }),
    );

    break;
  }

  default:
    throw new Error("usage:s0|enqueue|republish|check|once|poll|reconcile|abandon|expire");
}
