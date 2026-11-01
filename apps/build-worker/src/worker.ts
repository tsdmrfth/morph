import { rm } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import type { Tables } from "@morph/db";
import { assert, buildEnv, json, result, type Client } from "./common.ts";
import { channel, eas, messageFor, publish, selectUpdate } from "./eas.ts";
import { loadSnapshot } from "./snapshots.ts";
import { materializeShell, prepareExport, type BuildRow } from "./materialize.ts";

async function sourceBuild(client: Client, build: BuildRow) {
  assert(build.source_build_id, "missing_republish_source");
  const source = result(await client.from("builds").select("*").eq("id", build.source_build_id)
    .eq("status", "succeeded").eq("publication_state", "published").single());
  assert(source && source.snapshot_id === build.snapshot_id && source.user_id === build.user_id
    && source.platform === build.platform && source.test_render_failure === build.test_render_failure
    && source.eas_update_group_id, "republish_source_mismatch");
  return source;
}
export async function processBuild(client: Client, repo: string, job: Tables<"jobs">, workerId: string) {
  const payload = job.payload as { buildId?: string };
  const build = result(await client.from("builds").select("*").eq("id", payload.buildId!)
    .eq("user_id", job.user_id).eq("status", "running").single());
  assert(build, "claimed_build_missing");
  let root: string | undefined;
  try {
    const source = build.operation === "republish" ? await sourceBuild(client, build) : undefined;
    const prepared = source ? undefined : await prepareExport(repo, build,
      await loadSnapshot(client, build.snapshot_id, build.user_id));
    root = prepared?.root ?? await materializeShell(repo, build.shell_commit);
    // Republish needs EAS tooling/config only, no export. Install locked tooling.
    if (!prepared) {
      const { run } = await import("./common.ts");
      await run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: root, timeoutMs: 15 * 60_000 });
    }
    const cwd = `${root}/apps/shell`;
    const target = await channel(cwd, build);
    assert(target.group === build.expected_group_id, "eas_head_changed");
    // Historical dirty OTA is only the expected bootstrap head, never assigned a snapshot.
    const known = result(await client.from("builds").select("id").eq("eas_update_group_id", target.group).maybeSingle());
    const countResponse = await client.from("builds").select("id", { count: "exact", head: true }).eq("publication_state", "published");
    result(countResponse);
    assert(known || countResponse.count === 0, "unmapped_eas_head");
    result(await client.rpc("begin_build_publication", {
      p_job_id: job.id, p_worker_id: workerId,
      p_plan: json({ branch: target.branch, expectedGroup: target.group,
        artifacts: prepared?.artifacts ?? null, nativeManifestHash: prepared?.nativeManifestHash ?? null,
        sourceBuildId: source?.id ?? null, sourceGroup: source?.eas_update_group_id ?? null }),
    }));
    const update = await publish(cwd, build, target.branch, prepared?.env ?? buildEnv(), source?.eas_update_group_id ?? undefined);
    result(await client.rpc("finish_build_job", {
      p_job_id: job.id, p_worker_id: workerId,
      p_result: json({ ...update, artifacts: prepared?.artifacts ?? null,
        nativeManifestHash: prepared?.nativeManifestHash ?? null,
        sourceBuildId: source?.id ?? null, sourceGroup: source?.eas_update_group_id ?? null }),
    }));
    return update;
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown_build_failure";
    // If EAS was called, failure remains unresolved and blocks subsequent claims.
    // If this write also fails, the running/publishing row itself blocks the queue.
    result(await client.rpc("finish_build_job", {
      p_job_id: job.id, p_worker_id: workerId, p_error_code: code,
    }));
    throw new Error(code);
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
}
export async function poll(client: Client, repo: string, workerId: string, once: boolean) {
  do {
    const jobs = result(await client.rpc("claim_build_job", { p_worker_id: workerId }));
    const job = jobs?.[0];
    if (job) {
      console.log(JSON.stringify({ event: "build_claimed", jobId: job.id }));
      try { console.log(JSON.stringify({ event: "build_published", ...await processBuild(client, repo, job, workerId) })); }
      catch (error) {
        console.error(JSON.stringify({ event: "build_failed", jobId: job.id, code: error instanceof Error ? error.message : "unknown" }));
        if (once) throw error;
      }
    }
    if (!once) await setTimeout(3000);
  } while (!once);
}

export async function reconcile(client: Client, cwd: string, buildId: string, groupId: string) {
  const build = result(await client.from("builds").select("*").eq("id", buildId).single());
  assert(build && ["publishing", "reconcile_required"].includes(build.publication_state), "build_not_unresolved");
  const target = await channel(cwd, build);
  const update = selectUpdate(JSON.parse(await eas(cwd, ["update:view", groupId, "--json"])), build, target.branch);
  assert(update.message === messageFor(build.id), "reconciliation_identity_mismatch");
  result(await client.rpc("reconcile_build_publication", { p_build_id: build.id, p_result: json(update) }));
  return update;
}
