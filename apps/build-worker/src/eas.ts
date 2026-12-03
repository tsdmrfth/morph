import { join } from "node:path";
import { assert, buildEnv, run, uuid } from "./common.ts";
import type { BuildRow } from "./materialize.ts";

export interface Update {
  id: string;
  group: string;
  branch: string;
  message: string;
  runtimeVersion: string;
  platform: string;
  isRollBackToEmbedded?: boolean;
}

interface CliUpdate {
  id: string;
  group: string;
  branch: string | { name: string };
  message: string;
  runtimeVersion?: string;
  runtime?: { version: string };
  platform: string;
  isRollBackToEmbedded?: boolean;
}

/** Expected group for the first publish of a runtime that has no head on the channel yet. */
export const BOOTSTRAP_GROUP = "00000000-0000-0000-0000-000000000000";

export const messageFor = (buildId: string) => `morph-build:${uuid(buildId)}`;

export function selectUpdate(value: unknown, build: BuildRow, branch: string): Update {
  assert(Array.isArray(value) && value.length === 1, "unexpected_eas_updates");
  // `update`/`update:view` return flattened records; 27.2.0 `update:republish`
  // returns raw GraphQL records with nested branch/runtime objects.
  const update = value[0] as CliUpdate;
  const branchName = typeof update.branch === "string" ? update.branch : update.branch?.name;
  const runtimeVersion = update.runtimeVersion ?? update.runtime?.version;
  uuid(update.id);
  uuid(update.group);

  assert(
    branchName === branch &&
      update.platform === build.platform &&
      runtimeVersion === build.runtime_version &&
      update.message === messageFor(build.id) &&
      (!update.runtimeVersion ||
        !update.runtime ||
        update.runtimeVersion === update.runtime.version) &&
      !update.isRollBackToEmbedded,
    "eas_result_mismatch",
  );

  // Return only stable public identifiers, never signed URLs/CLI credential data.
  return {
    id: update.id,
    group: update.group,
    branch,
    message: update.message,
    runtimeVersion,
    platform: update.platform,
  };
}

export function selectChannel(value: unknown, platform: string, runtime: string) {
  const channel = (
    value as {
      currentPage?: {
        name: string;
        isPaused: boolean;
        branchMapping: string;
        updateBranches: {
          id: string;
          name: string;
          updateGroups: {
            group: string;
            platform: string;
            runtime: { version: string };
            isRollBackToEmbedded: boolean;
          }[][];
        }[];
      };
    }
  ).currentPage;

  assert(channel?.name === "production" && !channel.isPaused, "channel_not_available");

  const mapping = JSON.parse(channel.branchMapping) as {
    version: number;
    data: { branchId: string; branchMappingLogic: string }[];
  };

  assert(
    mapping.version === 0 &&
      mapping.data.length === 1 &&
      mapping.data[0]?.branchMappingLogic === "true",
    "channel_rollout_unsupported",
  );

  const branch = channel.updateBranches.find((branch) => branch.id === mapping.data[0]?.branchId);
  assert(branch, "channel_branch_missing");

  const compatible = branch.updateGroups
    .flat()
    .find((update) => update.platform === platform && update.runtime.version === runtime);

  // No head for this platform+runtime: only an explicit BOOTSTRAP_GROUP build may publish.
  if (!compatible) {
    return { branch: branch.name, group: BOOTSTRAP_GROUP };
  }

  assert(!compatible.isRollBackToEmbedded, "compatible_group_missing");

  return { branch: branch.name, group: uuid(compatible.group) };
}

export function easEnv(cwd: string, env = buildEnv()): NodeJS.ProcessEnv {
  // Workspaces intentionally have no .git. Avoid pre-JSON Git-root warnings and
  // keep EAS's project root at the materialized monorepo, not apps/shell.
  return {
    ...env,
    HOME: process.env.HOME,
    EAS_PROJECT_ROOT: join(cwd, "../.."),
    EXPO_TOKEN: process.env.EXPO_TOKEN,
  };
}

export function eas(cwd: string, args: string[], env = buildEnv()) {
  // Only call this on the clean trusted publisher workspace, never a runner
  // volume. Local operator mode may use the existing CLI session under HOME.
  return run(process.execPath, [join(cwd, "node_modules/eas-cli/bin/run"), ...args], {
    cwd,
    env: easEnv(cwd, env),
    timeoutMs: 10 * 60_000,
  });
}

export async function channel(cwd: string, build: BuildRow) {
  return selectChannel(
    JSON.parse(await eas(cwd, ["channel:view", "production", "--json", "--non-interactive"])),
    build.platform,
    build.runtime_version,
  );
}

export async function publish(
  cwd: string,
  build: BuildRow,
  branch: string,
  env: NodeJS.ProcessEnv,
  sourceGroup?: string,
) {
  const args =
    build.operation === "republish"
      ? ["update:republish", "--group", uuid(sourceGroup!), "--destination-channel", "production"]
      : [
          "update",
          "--branch",
          branch,
          "--skip-bundler",
          "--input-dir",
          "dist",
          "--environment",
          "production",
        ];

  const raw = await eas(
    cwd,
    [
      ...args,
      "--platform",
      build.platform,
      "--message",
      messageFor(build.id),
      "--non-interactive",
      "--json",
    ],
    env,
  );

  return selectUpdate(JSON.parse(raw), build, branch);
}
