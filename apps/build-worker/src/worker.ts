import { rm } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import type { Tables } from "@morph/db";
import { assert, buildEnv, json, result, startHeartbeat, type Client } from "./common.ts";
import { BOOTSTRAP_GROUP, channel, eas, messageFor, publish, selectUpdate } from "./eas.ts";
import { loadSnapshot } from "./snapshots.ts";
import { materializeShell, prepareExport, preparePublisher, type BuildRow } from "./materialize.ts";
import { trace, traceSpan, withTrace } from "./trace.ts";

async function sourceBuild(client: Client, build: BuildRow) {
  assert(build.source_build_id, "missing_republish_source");

  const source = result(
    await client
      .from("builds")
      .select("*")
      .eq("id", build.source_build_id)
      .eq("status", "succeeded")
      .eq("publication_state", "published")
      .single(),
  );

  assert(
    source &&
      source.snapshot_id === build.snapshot_id &&
      source.user_id === build.user_id &&
      source.platform === build.platform &&
      source.test_render_failure === build.test_render_failure &&
      source.eas_update_group_id,
    "republish_source_mismatch",
  );

  return source;
}

export async function processBuild(
  client: Client,
  repo: string,
  job: Tables<"jobs">,
  workerId: string,
) {
  const payload = job.payload as { requestId?: string; buildId?: string };

  return withTrace(
    { requestId: payload.requestId, buildId: payload.buildId, jobId: job.id, workerId },
    () => traceSpan("build_job", {}, () => processBuildInner(client, repo, job, workerId)),
  );
}

async function processBuildInner(
  client: Client,
  repo: string,
  job: Tables<"jobs">,
  workerId: string,
) {
  const payload = job.payload as { buildId?: string };

  const build = result(
    await client
      .from("builds")
      .select("*")
      .eq("id", payload.buildId!)
      .eq("user_id", job.user_id)
      .eq("status", "running")
      .single(),
  );

  assert(build, "claimed_build_missing");
  const requestId = (job.payload as { requestId?: string }).requestId;

  const report = async (code: string) => {
    trace("build_progress", { code });

    if (requestId) {
      result(
        await client.rpc("append_request_event", {
          p_request_id: requestId,
          p_code: code,
          p_job_id: job.id,
          p_worker_id: workerId,
        }),
      );

      console.log(JSON.stringify({ event: "request_progress", requestId, code }));
    }
  };

  let root: string | undefined;
  const stopHeartbeat = startHeartbeat(client, job.id, workerId);

  try {
    const source = build.operation === "republish" ? await sourceBuild(client, build) : undefined;
    await report("build_export");

    const prepared = source
      ? undefined
      : await prepareExport(
          repo,
          build,
          await loadSnapshot(client, build.snapshot_id, build.user_id),
        );

    root = prepared?.root ?? (await materializeShell(repo, build.shell_commit));

    // Republish needs EAS tooling/config only, no export. Install locked tooling.
    if (!prepared) {
      await preparePublisher(root);
    }

    const cwd = `${root}/apps/shell`;
    const target = await channel(cwd, build);
    assert(target.group === build.expected_group_id, "eas_head_changed");
    const bootstrap = target.group === BOOTSTRAP_GROUP;
    assert(!bootstrap || (prepared && build.operation === "publish"), "bootstrap_requires_publish");

    // Historical dirty OTA is only the expected bootstrap head, never assigned a snapshot.
    const known = bootstrap
      ? null
      : result(
          await client
            .from("builds")
            .select("*")
            .eq("eas_update_group_id", target.group)
            .maybeSingle(),
        );

    const countResponse = await client
      .from("builds")
      .select("id", { count: "exact", head: true })
      .eq("publication_state", "published");

    result(countResponse);
    assert(bootstrap || known || countResponse.count === 0, "unmapped_eas_head");

    if (prepared && known) {
      const binarySource = known.source_build_id
        ? result(
            await client
              .from("builds")
              .select("publication_result")
              .eq("id", known.source_build_id)
              .single(),
          )
        : known;

      const nativeHash = (
        binarySource?.publication_result as { nativeManifestHash?: string } | null
      )?.nativeManifestHash;

      assert(nativeHash && nativeHash === prepared.nativeManifestHash, "native_binary_required");
    }

    // Report before the publication barrier: a failure here must not leave an unresolved state.
    await report("eas_publish");

    result(
      await client.rpc("begin_build_publication", {
        p_job_id: job.id,
        p_worker_id: workerId,
        p_plan: json({
          branch: target.branch,
          expectedGroup: target.group,
          artifacts: prepared?.artifacts ?? null,
          nativeManifestHash: prepared?.nativeManifestHash ?? null,
          runnerImage: prepared?.runnerImage ?? null,
          sourceBuildId: source?.id ?? null,
          sourceGroup: source?.eas_update_group_id ?? null,
        }),
      }),
    );

    const update = await traceSpan("eas_publish", {}, () =>
      publish(
        cwd,
        build,
        target.branch,
        prepared?.env ?? buildEnv(),
        source?.eas_update_group_id ?? undefined,
      ),
    );

    await traceSpan("finish_build_job", {}, async () =>
      result(
        await client.rpc("finish_build_job", {
          p_job_id: job.id,
          p_worker_id: workerId,
          p_result: json({
            ...update,
            artifacts: prepared?.artifacts ?? null,
            nativeManifestHash: prepared?.nativeManifestHash ?? null,
            runnerImage: prepared?.runnerImage ?? null,
            sourceBuildId: source?.id ?? null,
            sourceGroup: source?.eas_update_group_id ?? null,
          }),
        }),
      ),
    );

    trace("build_published", {
      snapshotId: build.snapshot_id,
      updateId: update.id,
      group: update.group,
    });

    return update;
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown_build_failure";

    // If EAS was called, failure remains unresolved and blocks subsequent claims.
    // If this write also fails, the running/publishing row itself blocks the queue.
    result(
      await client.rpc("finish_build_job", {
        p_job_id: job.id,
        p_worker_id: workerId,
        p_error_code: code,
      }),
    );

    throw new Error(code);
  } finally {
    stopHeartbeat();

    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  }
}

export async function poll(client: Client, repo: string, workerId: string, once: boolean) {
  do {
    const jobs = result(await client.rpc("claim_build_job", { p_worker_id: workerId }));
    const job = jobs?.[0];

    if (job) {
      console.log(JSON.stringify({ event: "build_claimed", jobId: job.id }));

      try {
        console.log(
          JSON.stringify({
            event: "build_published",
            ...(await processBuild(client, repo, job, workerId)),
          }),
        );
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "build_failed",
            jobId: job.id,
            code: error instanceof Error ? error.message : "unknown",
          }),
        );

        if (once) {
          throw error;
        }
      }
    }

    if (!once) {
      await setTimeout(3000);
    }
  } while (!once);
}

export async function reconcile(client: Client, cwd: string, buildId: string, groupId: string) {
  const build = result(await client.from("builds").select("*").eq("id", buildId).single());

  assert(
    build && ["publishing", "reconcile_required"].includes(build.publication_state),
    "build_not_unresolved",
  );

  const target = await channel(cwd, build);

  const update = selectUpdate(
    JSON.parse(await eas(cwd, ["update:view", groupId, "--json"])),
    build,
    target.branch,
  );

  assert(update.message === messageFor(build.id), "reconciliation_identity_mismatch");

  result(
    await client.rpc("reconcile_build_publication", {
      p_build_id: build.id,
      p_result: json(update),
    }),
  );

  return update;
}

/** Closes an unresolved build only when the channel head proves nothing was published. */
export async function abandon(client: Client, cwd: string, buildId: string) {
  const build = result(await client.from("builds").select("*").eq("id", buildId).single());

  assert(
    build &&
      ["publishing", "reconcile_required"].includes(build.publication_state) &&
      !build.eas_update_group_id,
    "build_not_unresolved",
  );

  const target = await channel(cwd, build);
  assert(target.group === build.expected_group_id, "eas_head_changed");

  result(await client.rpc("abandon_build_publication", { p_build_id: build.id }));
}
