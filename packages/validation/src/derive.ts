import { createHash } from "node:crypto";
import { manifestHash, parseManifest, type RuntimeManifest } from "./manifest.ts";

/** Committed in the shell repo next to the app it describes; the agent workspace never contains it. */
export const POLICY_PATH = "apps/shell/runtime-policy.json";

export const CONFIG_PATH = "apps/shell/app.config.ts";

export const LOCK_PATH = "pnpm-lock.yaml";

/** The user app resolves its packages (and their types) through its own peer dependencies. */
export const USER_APP_PACKAGE_PATH = "core/user-app/package.json";

const SHELL_IMPORTER = "apps/shell";

const POLICY_KEYS = [
  "schemaVersion",
  "platforms",
  "dependencies",
  "nativeModules",
  "permissions",
  "allowedImports",
  "typeOnlyImports",
];

const fail = (code: string): never => {
  throw new Error(`manifest_derive:${code}`);
};

/** Reads one committed file at the shell commit. Throws when it is missing. */
export type ReadCommitted = (path: string) => Buffer | Uint8Array;

/**
 * Exact versions of the direct dependencies of the shell app, from the lock's importer section. Peer suffixes
 * such as `0.88.1(react@19.3.0)` are cut; workspace links are not packages and are skipped.
 */
export function lockedVersions(lock: string, importer = SHELL_IMPORTER): Record<string, string> {
  const lines = lock.split("\n");
  const start = lines.findIndex((line) => line === "importers:");

  if (start < 0) {
    return fail("lock_importers_missing");
  }

  let inImporter = false;
  let section = "";
  let name = "";
  const versions: Record<string, string> = {};

  for (const line of lines.slice(start + 1)) {
    if (line && !line.startsWith(" ")) {
      break; // The next top-level key ends the importers block.
    }

    const indent = line.length - line.trimStart().length;
    const text = line.trim();

    if (!text) {
      continue;
    }

    if (indent === 2) {
      inImporter = text === `${importer}:`;
      section = "";
    } else if (inImporter && indent === 4) {
      section = text.replace(/:$/, "");
    } else if (
      inImporter &&
      indent === 6 &&
      (section === "dependencies" || section === "devDependencies")
    ) {
      name = text.replace(/:$/, "").replace(/^'|'$/g, "");
    } else if (inImporter && indent === 8 && text.startsWith("version: ") && name) {
      const version = text.slice("version: ".length).split("(")[0]!.trim();

      if (!version.startsWith("link:")) {
        versions[name] = version;
      }
    }
  }

  return versions;
}

/**
 * Builds the runtime manifest of a shell commit: the committed policy file, the literal runtimeVersion of
 * app.config.ts, and exact versions plus the lock hash from pnpm-lock.yaml. The commit hash is added here and
 * never stored in the policy file (it would reference itself). Throws a fixed code on anything unexpected.
 */
export function deriveManifest(baseShellCommit: string, read: ReadCommitted): RuntimeManifest {
  let policy: Record<string, unknown>;

  try {
    policy = JSON.parse(Buffer.from(read(POLICY_PATH)).toString("utf8"));
  } catch {
    return fail("policy_unreadable");
  }

  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    return fail("policy_not_object");
  }

  if (Object.keys(policy).some((key) => !POLICY_KEYS.includes(key))) {
    return fail("policy_unknown_key");
  }

  const names = policy.dependencies;

  if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
    return fail("policy_dependencies");
  }

  const config = Buffer.from(read(CONFIG_PATH)).toString("utf8");
  const runtimeVersion = config.match(/runtimeVersion:\s*"([^"]+)"/)?.[1];

  if (!runtimeVersion) {
    return fail("runtime_version_missing");
  }

  const lock = Buffer.from(read(LOCK_PATH));
  const locked = lockedVersions(lock.toString("utf8"));
  const dependencies: Record<string, string> = {};

  for (const name of names as string[]) {
    const version = locked[name];

    if (!version) {
      return fail(`dependency_not_locked:${name}`);
    }

    dependencies[name] = version;
  }

  // A package the policy allows but the user app does not declare cannot be resolved by the type check, and
  // the build would fail on code the validator accepted. Refuse the shell commit instead.
  let peers: Record<string, unknown>;

  try {
    peers =
      JSON.parse(Buffer.from(read(USER_APP_PACKAGE_PATH)).toString("utf8")).peerDependencies ?? {};
  } catch {
    return fail("user_app_package_unreadable");
  }

  for (const [name, version] of Object.entries(dependencies)) {
    if (peers[name] !== version) {
      return fail(`user_app_peer_mismatch:${name}`);
    }
  }

  return parseManifest({
    ...policy,
    baseShellCommit,
    runtimeVersion,
    dependencyLockHash: createHash("sha256").update(lock).digest("hex"),
    dependencies,
  });
}

export interface ParentIdentity {
  baseShellCommit: string;
  runtimeVersion: string;
  dependencyLockHash: string;
  /** The hash stored on the snapshot row; null for a legacy parent. */
  runtimeManifestHash: string | null;
}

/**
 * True when a manifest belongs to a parent: its hash is the recorded one and its commit, runtime and lock are
 * the parent's own. A parent without a recorded hash has no manifest to match.
 */
export function manifestMatchesParent(manifest: RuntimeManifest, parent: ParentIdentity): boolean {
  return (
    parent.runtimeManifestHash !== null &&
    manifestHash(manifest) === parent.runtimeManifestHash &&
    manifest.baseShellCommit === parent.baseShellCommit &&
    manifest.runtimeVersion === parent.runtimeVersion &&
    manifest.dependencyLockHash === parent.dependencyLockHash
  );
}
